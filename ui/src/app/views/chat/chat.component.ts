import { Component, inject, OnInit, OnDestroy, signal, computed, viewChild, ElementRef, afterNextRender, effect, input, HostListener } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ChatService, ChatTab, WHATS_NEW_TAB } from '../../services/chat.service';
import { WhatsNewService } from '../../services/whats-new.service';
import { AgentsService } from '../../services/agents.service';
import { LMSTUDIO_MODEL_ID } from '../../services/api.service';
import { LmStudioPickerComponent } from '../../components/lmstudio-picker/lmstudio-picker.component';
import { ApiService, ChatAttachment, ChatMessage, ProgressStep, ResultFile } from '../../services/api.service';
import { DatePipe } from '@angular/common';
import { MarkdownPipe } from '../../pipes/markdown.pipe';
import { linkKey, type LinkCheck } from '../../pipes/sanitize-html';
import { watchMermaid } from '../../pipes/mermaid-render';
import { IconComponent } from '../../components/icon/icon.component';
import { DropOverlayComponent } from '../../components/drop-overlay/drop-overlay.component';
import { HeldActionComponent } from '../../components/held-action/held-action.component';
import { ModelCardComponent } from '../../components/model-card/model-card.component';
import { MediaCardComponent } from '../../components/media-card/media-card.component';
import { ResultViewComponent, asResultView, type ResultViewData } from '../../components/result-view/result-view.component';
import { BrowserPanelComponent } from '../../components/browser-panel/browser-panel.component';
import { BrowserPanelService } from '../../services/browser-panel.service';
import { PlanCardComponent, type PlanVersionRef } from '../../components/plan-card/plan-card.component';
import { modelLabel } from '../../shared/model-groups';
import { CommandService, PaletteItem } from '../../services/command.service';

/** The largest file the clip takes until the server says its own limit (GET /upload/limits). */
const DEFAULT_MAX_ATTACHMENT_BYTES = 1024 * 1024 * 1024;

@Component({
  selector: 'app-chat',
  standalone: true,
  imports: [FormsModule, TranslatePipe, MarkdownPipe, DatePipe, IconComponent, HeldActionComponent, PlanCardComponent, DropOverlayComponent, ModelCardComponent, MediaCardComponent, ResultViewComponent, BrowserPanelComponent, LmStudioPickerComponent],
  templateUrl: './chat.component.html',
  styleUrl: './chat.component.css',
})
export class ChatComponent implements OnInit, OnDestroy {
  chat = inject(ChatService);
  /**
   * Inside another view (a project's tab): only the messages and the box to write in. The
   * host chooses the chat with ChatService.switchTab; the tabs, the browser panel and the
   * "What's new" notice belong to the Chat view.
   */
  embedded = input(false);
  /** The project this chat is embedded in, so an agent's profile opened from here can lead back to it. */
  projectId = input<string | null>(null);
  agents = inject(AgentsService);
  private api = inject(ApiService);
  commands = inject(CommandService);
  whatsNew = inject(WhatsNewService);
  browser = inject(BrowserPanelService);
  readonly whatsNewTab = WHATS_NEW_TAB;
  readonly isWhatsNew = computed(() => this.chat.activeTab() === WHATS_NEW_TAB);
  /** The agent of the open chat writes its answers with the model in use in LM Studio. */
  readonly writesWithLmStudio = computed(() => {
    const tab = this.chat.activeTab();
    return this.agents.agents().find(a => a.id === tab)?.textModel === LMSTUDIO_MODEL_ID;
  });
  private router = inject(Router);
  private translate = inject(TranslateService);

  // Working row: which tasks have their step list open, and a clock for the elapsed time.
  private openSteps = signal<ReadonlySet<string>>(new Set());
  readonly now = signal(Date.now());
  private clock?: ReturnType<typeof setInterval>;

  // Mirrors the active chat's draft (ChatService keeps the real thing).
  inputValue = signal('');
  editingMsgId = signal<string | null>(null);
  editingText = signal('');
  /** Rows for the edit box: enough for the text (long lines wrap), between 4 and 20. */
  editRows = computed(() => {
    const lines = this.editingText().split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 80)), 0);
    return Math.min(20, Math.max(4, lines));
  });
  editBox = viewChild<ElementRef<HTMLTextAreaElement>>('editBox');
  copiedMsgId = signal<string | null>(null);

  messagesEnd = viewChild<ElementRef>('messagesEnd');
  messagesArea = viewChild<ElementRef<HTMLElement>>('messagesArea');
  tabsBar = viewChild<ElementRef<HTMLElement>>('tabsBar');
  private readonly revealOnTabChange = effect(() => { this.chat.activeTab(); this.revealActiveTab(); });

  // Floating "scroll to bottom" button: shown once the user has scrolled up
  // far enough from the latest message.
  showScrollDown = signal(false);

  // Last tab the auto-scroll effect saw, to tell "opened a chat" apart from
  // "a new message arrived in the current one".
  private lastScrolledTab = '';
  // What the auto-scroll effect last saw of the current chat (length + last message +
  // whether it was still typing): a poll that changes none of it must not scroll.
  private lastScrollKey = '';

  // Upgrades ```mermaid blocks in rendered messages to SVG diagrams.
  private stopMermaid?: () => void;

  constructor() {
    afterNextRender(() => {
      const area = this.messagesArea()?.nativeElement;
      if (area) this.stopMermaid = watchMermaid(area);
    });
    // Each chat keeps its own unsent text and attachments.
    effect(() => {
      const tab = this.chat.activeTab();
      this.inputValue.set(this.chat.getDraft(tab));
      this.attachments.set(this.chat.getPendingAttachments(tab));
    });
    // The message box is as tall as its text: whenever the text changes (typing, a paste, a
    // sent message, another chat's draft) it is measured again, once the text is in the box.
    effect(() => { this.inputValue(); setTimeout(() => this.fitInput()); });
    // Opening or switching to a chat jumps to the latest message (not the first).
    // A new message in the current chat (or a reply that just finished) pulls the view
    // down only while the user is already near the bottom, so scrolling up to read older
    // history isn't undone. The history is polled every couple of seconds and each poll
    // replaces the list, so the effect re-runs constantly: it only acts when the last
    // message actually changed, never on a poll that brought the same thing again
    // (that used to yank the view back to the start of a long reply while reading it).
    effect(() => {
      const tab = this.chat.activeTab();
      const list = this.chat.messagesByChannel()[tab] ?? [];
      const last = list[list.length - 1];
      // While the agent works its row grows without any new message: the line with what it
      // is doing, then the "see steps" link once there are two. Each step counts as a change,
      // so the row stays in sight instead of sliding under the message box.
      const working = last?.isTyping ? `t${last.progress?.steps?.length ?? 0}` : '';
      const key = `${tab}|${list.length}|${last?.id ?? ''}|${working}`;
      const opened = tab !== this.lastScrolledTab;
      const changed = key !== this.lastScrollKey;
      this.lastScrolledTab = tab;
      this.lastScrollKey = key;
      if (!opened && list.length === 0) return;
      if (opened) this.scrollToBottom('auto');
      else if (changed && this.isNearBottom()) this.scrollToLatest();
    });
  }

  ngOnInit(): void {
    if (!this.embedded()) this.browser.attach();
    this.api.getUploadLimits().subscribe({ next: l => { if (l?.maxBytes > 0) this.maxAttachmentBytes.set(l.maxBytes); }, error: () => { /* the default stands */ } });
    this.revealActiveTab();
    this.clock = setInterval(() => this.now.set(Date.now()), 1000);
    if (this.chat.activeTab() !== WHATS_NEW_TAB) {
      this.chat.fetchHistory(this.chat.activeTab());
      this.chat.startPolling(this.chat.activeTab());
    }
    if (!this.embedded()) this.whatsNew.check();
    this.commands.load();
    // Engine ids (Leonardo uses bare UUIDs) become readable names once the
    // shared model list arrives; until then the footer shows the id.
    this.api.getModelsShared().subscribe({
      next: models => this.modelNames.set(new Map(models.map(m => [m.id, modelLabel(m.name)]))),
      error: () => {},
    });
  }

  ngOnDestroy(): void {
    if (!this.embedded()) this.browser.detach();
    if (this.clock) clearInterval(this.clock);
    this.chat.stopPolling();
    this.stopMermaid?.();
  }

  // The chat's history plus the local command notes, in time order.
  get messages(): ChatMessage[] {
    const tab = this.chat.activeTab();
    const history = this.chat.messagesByChannel()[tab] ?? [];
    const notes = this.chat.systemByChannel()[tab] ?? [];
    if (!notes.length) return history;
    return [...history, ...notes].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  // ── Command palette ──
  // Typing "/" opens it; it lists commands and agents matching the token after
  // the slash until the first space. Enter runs the line (or completes the
  // highlighted entry while the token is still being typed).
  paletteIndex = signal(0);
  paletteOpen = computed(() => /^\/[^\s]*$/.test(this.inputValue()));
  paletteItems = computed<PaletteItem[]>(() => this.paletteOpen() ? this.commands.suggestions(this.inputValue().slice(1)) : []);

  completePalette(item: PaletteItem): void {
    this.onInput(`/${item.name} `);
    this.paletteIndex.set(0);
    this.inputField()?.nativeElement.focus();
  }

  inputField = viewChild<ElementRef<HTMLTextAreaElement>>('inputField');

  /**
   * The message box grows with what is written in it, from one line up to two fifths of the
   * window's height; a longer text scrolls inside it. A pasted prompt of many lines can be
   * read and corrected before it is sent, and the conversation keeps most of the window.
   */
  @HostListener('window:resize')
  fitInput(): void {
    const el = this.inputField()?.nativeElement;
    if (!el) return;
    const wasAtBottom = this.isNearBottom();
    const before = el.offsetHeight;
    el.style.height = 'auto';
    const wanted = el.scrollHeight + (el.offsetHeight - el.clientHeight);
    const max = Math.max(120, Math.round(window.innerHeight * 0.4));
    el.style.height = `${Math.min(wanted, max)}px`;
    el.style.overflowY = wanted > max ? 'auto' : 'hidden';
    // A taller box takes room from the messages: the last one stays in sight.
    if (el.offsetHeight !== before && wasAtBottom) this.scrollToBottom('auto');
  }

  onInput(text: string): void {
    this.inputValue.set(text);
    this.chat.setDraft(this.chat.activeTab(), text);
  }

  send(): void {
    const val = this.inputValue().trim();
    if (val.startsWith('/')) {
      this.commands.run(val);
      this.onInput('');
      this.paletteIndex.set(0);
      this.scrollToBottom();
      return;
    }
    const atts = this.attachments();
    if ((!val && atts.length === 0) || this.uploadingCount() > 0) return;
    let prompt = val;
    if (atts.length > 0) {
      // Marker block parsed by the workers (buildUserMessage in @hydraops/llm)
      prompt = `${val}\n\n[ATTACHMENTS]\n${atts.map(a => `- ${a.path} (${a.mime})`).join('\n')}`.trim();
    }
    const revising = this.revisingPlan();
    if (revising?.taskId && atts.length === 0) this.chat.sendPlanRevision(revising.taskId, prompt, this.chat.activeTab());
    else this.chat.sendMessage(prompt, this.chat.activeTab());
    this.sendAsNew.set(false);
    this.onInput('');
    this.setAttachments([]);
    this.scrollToBottom();
  }

  // ── Agent profile from the chat ──
  // The API sends agentId with every agent message; the name and the active
  // tab remain as a safety net for old history.
  agentIdFor(msg: ChatMessage): string | null {
    if (msg.role !== 'assistant') return null;
    if (msg.agentId) return msg.agentId;
    const name = (msg.agentName ?? '').toLowerCase();
    const known = this.agents.agents().find(a => a.id === name || a.name.toLowerCase() === name);
    if (known) return known.id;
    const tab = this.chat.activeTab();
    return tab === 'main' || tab.startsWith('project:') ? null : tab;
  }

  openProfile(msg: ChatMessage): void {
    const id = this.agentIdFor(msg);
    const project = this.projectId();
    if (id) this.router.navigate(['/agents'], { queryParams: project ? { select: id, project } : { select: id } });
  }

  // ── Attachments ──
  attachments = signal<ChatAttachment[]>([]);
  /** Attachments on their way up: how much of each has gone, and how to stop it. */
  uploads = signal<{ id: number; name: string; sent: number; stop: () => void }[]>([]);
  uploadingCount = computed(() => this.uploads().length);
  private uploadSeq = 0;
  /** The largest attachment, in bytes and as the texts say it ("1 GB"). */
  maxAttachmentBytes = signal(DEFAULT_MAX_ATTACHMENT_BYTES);
  maxAttachmentText = computed(() => {
    const n = this.maxAttachmentBytes();
    return n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 / 1024)} MB`;
  });
  attachError = signal('');
  attachInput = viewChild<ElementRef<HTMLInputElement>>('attachInput');

  openAttachPicker(): void {
    this.attachError.set('');
    this.attachInput()?.nativeElement.click();
  }

  onAttachSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.addFiles(files);
  }

  // Files dragged over the chat: the view shows where to drop them. Only drags that
  // carry files count (not a text selection), and never on the What's new tab, which
  // has no message box. The counter follows enter/leave across child elements.
  dropActive = signal(false);
  private dragDepth = 0;
  private carriesFiles(event: DragEvent): boolean {
    return !this.isWhatsNew() && Array.from(event.dataTransfer?.types ?? []).includes('Files');
  }
  onDragEnter(event: DragEvent): void {
    if (!this.carriesFiles(event)) return;
    event.preventDefault();
    this.dragDepth++;
    this.dropActive.set(true);
  }
  onDragOver(event: DragEvent): void {
    if (!this.carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }
  onDragLeave(event: DragEvent): void {
    if (!this.carriesFiles(event)) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) this.dropActive.set(false);
  }
  onDrop(event: DragEvent): void {
    if (!this.carriesFiles(event)) return;
    event.preventDefault();
    this.dragDepth = 0;
    this.dropActive.set(false);
    this.attachError.set('');
    this.addFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  // Ctrl+V in the message box: a copied image (a screenshot) is attached. When the
  // clipboard also has text (a copy from a document carries both), the text is pasted
  // as usual and the picture is left out.
  onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    const files = Array.from(data?.files ?? []);
    if (!files.length || data?.getData('text/plain')) return;
    event.preventDefault();
    this.attachError.set('');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    // A pasted picture is always named "image.png": give each its own name.
    this.addFiles(files.map((f, i) => {
      const ext = f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.')) : '.png';
      return new File([f], `pasted-${stamp}${files.length > 1 ? '-' + (i + 1) : ''}${ext}`, { type: f.type });
    }));
  }

  private addFiles(files: File[]): void {
    for (const file of files) {
      if (file.size > this.maxAttachmentBytes()) {
        this.attachError.set(`${file.name}: ${this.translate.instant('chat.attachTooBig', { size: this.maxAttachmentText() })}`);
        continue;
      }
      const id = ++this.uploadSeq;
      const gone = () => this.uploads.update(list => list.filter(u => u.id !== id));
      const sub = this.api.uploadChatFileWithProgress(file).subscribe({
        next: step => {
          if (step.done) { gone(); this.setAttachments([...this.attachments(), step.done]); }
          else this.uploads.update(list => list.map(u => u.id === id ? { ...u, sent: step.sent } : u));
        },
        error: err => {
          gone();
          const code = err?.error?.error;
          const key = err?.status === 413 || code === 'too_large' ? 'attachTooBig' : code === 'no_space' ? 'attachNoSpace' : 'attachFailed';
          this.attachError.set(`${file.name}: ${this.translate.instant('chat.' + key, { size: this.maxAttachmentText() })}`);
        },
      });
      this.uploads.update(list => [...list, { id, name: file.name, sent: 0, stop: () => { sub.unsubscribe(); gone(); } }]);
    }
  }

  removeAttachment(att: ChatAttachment): void {
    this.setAttachments(this.attachments().filter(x => x !== att));
  }

  private setAttachments(atts: ChatAttachment[]): void {
    this.attachments.set(atts);
    this.chat.setPendingAttachments(this.chat.activeTab(), atts);
  }

  isImage(mime: string): boolean {
    return mime.startsWith('image/');
  }

  fileIcon(att: { mime: string; name: string }): string {
    if (this.isImage(att.mime)) return 'image';
    const ext = att.name.split('.').pop()?.toLowerCase() ?? '';
    if (['pdf'].includes(ext)) return 'file';
    if (['csv', 'xlsx', 'xls', 'tsv'].includes(ext)) return 'stats';
    if (['md', 'txt', 'doc', 'docx', 'log'].includes(ext)) return 'file';
    return 'paperclip';
  }

  // ── Attachment rendering inside sent messages ──
  private static readonly ATTACH_RE = /\n*\[ATTACHMENTS\]\n([\s\S]*)$/;

  displayContent(msg: ChatMessage): string {
    // Backend system errors carry a code in resultMeta; show them in the
    // user's language (llm.errors.* in the locale files). The English text in
    // `content` stays as the fallback for unknown codes and for Telegram.
    const code = (msg.resultMeta as Record<string, unknown> | undefined)?.['errorCode'];
    if (typeof code === 'string' && code) {
      const key = `llm.errors.${code}`;
      const reason = (msg.resultMeta as Record<string, unknown> | undefined)?.['error'];
      const translated = this.translate.instant(key, { reason: typeof reason === 'string' ? reason : '' });
      if (translated !== key) return translated;
    }
    return (msg.content || '').replace(ChatComponent.ATTACH_RE, '').trim();
  }

  msgAttachments(msg: ChatMessage): { name: string; mime: string; url: string }[] {
    const m = (msg.content || '').match(ChatComponent.ATTACH_RE);
    if (!m) return [];
    return m[1]
      .split('\n').map(l => l.trim()).filter(l => l.startsWith('-'))
      .map(l => /^-\s*(.+?)\s*\(([^()]+)\)\s*$/.exec(l))
      .filter((x): x is RegExpExecArray => !!x)
      .map(x => ({
        name: x[1].split('/').pop() ?? x[1],
        mime: x[2],
        url: this.api.storageUrl(x[1].replace(/^storage\//, '')),
      }));
  }

  onKeydown(e: KeyboardEvent): void {
    if (this.paletteOpen() && this.paletteItems().length) {
      const n = this.paletteItems().length;
      if (e.key === 'ArrowDown') { e.preventDefault(); this.paletteIndex.set((this.paletteIndex() + 1) % n); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); this.paletteIndex.set((this.paletteIndex() - 1 + n) % n); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        const item = this.paletteItems()[Math.min(this.paletteIndex(), n - 1)];
        // An exact command name runs on Enter; anything else completes first.
        const typed = this.inputValue().slice(1).toLowerCase();
        if (e.key === 'Tab' || (item.kind === 'command' && item.name !== typed) || item.kind === 'agent') {
          e.preventDefault();
          this.completePalette(item);
          return;
        }
      }
    }
    if (e.key === 'Escape' && this.paletteOpen()) { this.onInput(''); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.send();
    }
  }

  /** A vertical wheel over the tabs scrolls them sideways (the bar has no visible scrollbar). */
  onTabsWheel(event: WheelEvent): void {
    const bar = this.tabsBar()?.nativeElement;
    if (!bar || bar.scrollWidth <= bar.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    bar.scrollLeft += event.deltaY;
  }

  /** The active tab is brought into view: with many agents it could sit past the bar's edge. */
  private revealActiveTab(): void {
    queueMicrotask(() => this.tabsBar()?.nativeElement.querySelector<HTMLElement>('.tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  }

  switchTab(tabId: string): void {
    this.chat.switchTab(tabId);
  }

  stopTask(msg: ChatMessage): void {
    if (msg.taskId) this.chat.cancelTask(msg.taskId, this.chat.activeTab());
  }

  closeTab(tabId: string, e: Event): void {
    e.stopPropagation();
    this.chat.closeTab(tabId);
  }

  deleteMsg(msg: ChatMessage): void {
    if (msg.taskId) this.chat.deleteMessage(msg.taskId, this.chat.activeTab());
  }

  startEdit(msg: ChatMessage): void {
    this.editingMsgId.set(msg.id);
    this.editingText.set(msg.content);
    // The box exists after the next render; put the cursor at the end of the text.
    setTimeout(() => {
      const box = this.editBox()?.nativeElement;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  }

  saveEdit(msg: ChatMessage): void {
    if (msg.taskId) {
      this.chat.editMessage(msg.taskId, this.editingText(), this.chat.activeTab());
    }
    this.cancelEdit();
  }

  cancelEdit(): void {
    this.editingMsgId.set(null);
    this.editingText.set('');
  }

  async copyMsg(msg: ChatMessage): Promise<void> {
    await navigator.clipboard.writeText(msg.content);
    this.copiedMsgId.set(msg.id);
    setTimeout(() => this.copiedMsgId.set(null), 2000);
  }

  // ── LLM footer: which model answered and what it cost ──
  // Workers store resultMeta.modelUsed and resultMeta.usage (AI SDK shape) with
  // every completed task; image/video tasks carry the model but no usage.
  modelUsed(msg: ChatMessage): string {
    return ((msg.resultMeta as Record<string, unknown> | undefined)?.['modelUsed'] as string) || '';
  }

  // "chatgpt:gpt-5.5" answered through the user's ChatGPT plan: the footer names the model and the plan.
  viaChatGPT(msg: ChatMessage): boolean { return this.modelUsed(msg).startsWith('chatgpt:'); }
  modelShown(msg: ChatMessage): string { return this.modelUsed(msg).replace(/^chatgpt:/, ''); }

  // The image/video engine that rendered the result, when there is one
  // (worker-graphic stores imageModel, worker-video videoModel). Shown next
  // to the LLM so the user sees both halves of a generation.
  private modelNames = signal<Map<string, string>>(new Map());

  engineUsed(msg: ChatMessage): string {
    const meta = msg.resultMeta as Record<string, unknown> | undefined;
    const video = meta?.['videoModel'] as string | undefined;
    const image = meta?.['imageModel'] as string | undefined;
    const name = (id: string) => this.modelNames().get(id) ?? this.modelNames().get(`leonardo:${id}`) ?? id;
    return video ? `🎬 ${name(video)}` : image ? `🎨 ${name(image)}` : '';
  }

  private usageOf(msg: ChatMessage): Record<string, number> | undefined {
    return (msg.resultMeta as Record<string, unknown> | undefined)?.['usage'] as
      | Record<string, number>
      | undefined;
  }

  tokensUsed(msg: ChatMessage): number {
    return this.usageOf(msg)?.['totalTokens'] ?? 0;
  }

  // Compact display: 850 → "850", 12345 → "12.3k".
  tokensLabel(msg: ChatMessage): string {
    const n = this.tokensUsed(msg);
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
  }

  // Exact input/output split on hover (AI SDK v5+ names with the legacy
  // prompt/completion fallback). Language-neutral arrows.
  tokensTooltip(msg: ChatMessage): string {
    const u = this.usageOf(msg);
    if (!u) return '';
    const input = u['inputTokens'] ?? u['promptTokens'];
    const output = u['outputTokens'] ?? u['completionTokens'];
    const parts: string[] = [];
    if (input != null) parts.push(`↑ ${input}`);
    if (output != null) parts.push(`↓ ${output}`);
    parts.push(`Σ ${this.tokensUsed(msg)}`);
    const cached = this.cachedTokens(msg);
    if (cached) parts.push(this.translate.instant('chat.tokensTipCached', { n: cached }));
    const rounds = this.roundsOf(msg);
    if (rounds > 1) parts.push(this.translate.instant('chat.tokensTipRounds', { n: rounds }));
    return parts.join(' · ');
  }

  // A task sends its whole prompt again on every round of the model, and the count adds them
  // all up: most of a large number is the same text read back from the provider's cache, at a
  // fraction of the price. The footer says how much, so the count is not read as the cost.
  private cachedTokens(msg: ChatMessage): number {
    const u = this.usageOf(msg) as Record<string, unknown> | undefined;
    const details = u?.['inputTokenDetails'] as Record<string, number> | undefined;
    const n = details?.['cacheReadTokens'] ?? (u?.['cachedInputTokens'] as number | undefined) ?? 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  private roundsOf(msg: ChatMessage): number {
    const steps = (msg.resultMeta as Record<string, unknown> | undefined)?.['steps'];
    return Array.isArray(steps) ? steps.length : 0;
  }
  /** The share of the input that came from the cache, in whole percent; 0 when none did. */
  cacheShare(msg: ChatMessage): number {
    const u = this.usageOf(msg);
    const input = u?.['inputTokens'] ?? u?.['promptTokens'] ?? 0;
    const cached = this.cachedTokens(msg);
    return input > 0 && cached > 0 ? Math.min(100, Math.round((cached / input) * 100)) : 0;
  }

  // ── What the agent is doing (working row) ──
  currentStep(msg: ChatMessage): ProgressStep | null {
    return msg.progress?.steps?.at(-1) ?? null;
  }

  stepsOpen(taskId?: string): boolean {
    return !!taskId && this.openSteps().has(taskId);
  }

  toggleSteps(taskId?: string): void {
    if (!taskId) return;
    const next = new Set(this.openSteps());
    const opening = !next.has(taskId);
    if (opening) next.add(taskId); else next.delete(taskId);
    this.openSteps.set(next);
    // The list opens downwards: when it belongs to the last row and the user is at the
    // bottom, the view follows it so the steps are not hidden behind the message box.
    const list = this.chat.messagesByChannel()[this.chat.activeTab()] ?? [];
    if (opening && list[list.length - 1]?.taskId === taskId && this.isNearBottom()) this.scrollToLatest();
  }

  /** Elapsed time since the task started (m:ss), ticking with the clock. */
  elapsed(msg: ChatMessage): string {
    const start = new Date(msg.progress?.startedAt ?? msg.timestamp).getTime();
    const sec = Math.max(0, Math.floor((this.now() - start) / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  private stepKind(step: ProgressStep): string {
    if (step.kind === 'thinking') return 'thinking';
    if (step.kind === 'held') return 'held';
    if (step.kind === 'wait') return 'wait';
    const t = (step.tool ?? '').toLowerCase();
    if (t === 'vault_read') return 'vaultRead';
    if (t === 'vault_find') return 'vaultFind';
    if (t === 'vault_note') return 'vaultNote';
    if (t === 'skills_view') return 'skill';
    if (t === 'create_skill') return 'createSkill';
    if (t === 'create_addon') return 'createAddon';
    if (t.startsWith('github')) return 'github';
    if (t === 'git_read' || t === 'git_write' || t === 'git_sync') return 'git';
    if (t.startsWith('project_')) return 'project';
    if (t.startsWith('huggingface')) return 'huggingface';
    if (t.startsWith('civitai')) return 'civitai';
    if (t === 'youtube_transcript') return 'youtube';
    if (t === 'send_to_telegram') return 'telegram';
    if (t === 'remember') return 'remember';
    if (t === 'recall') return 'recall';
    if (t === 'hydraops_docs') return 'manual';
    if (t === 'delegate_task') return 'delegate';
    if (t === 'generate_image') return 'image';
    if (t === 'generate_video') return 'video';
    if (t.includes('search') || t.includes('duckduckgo') || t.includes('perplexity')) return 'search';
    if (t.includes('fetch') || t.includes('markdownify') || t.includes('browse') || t.includes('read')) return 'read';
    return 'tool';
  }

  private static readonly STEP_ICONS: Record<string, string> = {
    thinking: '💭', held: '⏸', wait: '⏳', skill: '🧩', createSkill: '✨', github: '🐙', git: '🌿', project: '📁', huggingface: '🤗', civitai: '🧬', youtube: '▶️', telegram: '📨',
    remember: '🧠', recall: '🗂️', manual: '📘', delegate: '🤝', image: '🎨', video: '🎬', search: '🔎', read: '📄', tool: '🛠️',
    vaultRead: '🗄️', vaultFind: '🗄️', vaultNote: '📝',
  };

  stepIcon(step: ProgressStep): string {
    return ChatComponent.STEP_ICONS[this.stepKind(step)] ?? '🛠️';
  }

  stepText(step: ProgressStep): string {
    const kind = this.stepKind(step);
    const params = { ref: step.ref ?? '', tool: step.tool ?? '' };
    // Steps that name what they work on have a plain variant for when there is nothing to name.
    const withRef = ['search', 'read', 'skill', 'createSkill', 'github', 'git', 'project', 'huggingface', 'civitai', 'recall', 'delegate', 'youtube', 'vaultRead', 'vaultFind', 'vaultNote', 'wait'];
    const key = withRef.includes(kind) && !step.ref ? `chat.progress.${kind}NoRef` : `chat.progress.${kind}`;
    return this.translate.instant(key, params);
  }

  // ── /plan ──
  // The latest message of the chat is a plan waiting for the user: what they type next
  // goes to the agent as a revision of it, unless they choose to send a new request.
  sendAsNew = signal(false);
  pendingPlanMessage = computed<ChatMessage | null>(() => {
    const msgs = this.chat.messagesByChannel()[this.chat.activeTab()] ?? [];
    const last = msgs[msgs.length - 1];
    return last?.role === 'assistant' && last.plan?.status === 'pending' && last.taskId ? last : null;
  });
  revisingPlan = computed(() => (this.sendAsNew() ? null : this.pendingPlanMessage()));

  revisePlan(msg: ChatMessage, text: string): void {
    if (!msg.taskId) return;
    this.chat.sendPlanRevision(msg.taskId, text, this.chat.activeTab());
    this.scrollToBottom();
  }

  // Every version of the plan this message belongs to (the chain of revisions), oldest first.
  planVersions(msg: ChatMessage): PlanVersionRef[] {
    const msgs = this.chat.messagesByChannel()[this.chat.activeTab()] ?? [];
    const byTask = new Map<string, ChatMessage>();
    for (const m of msgs) if (m.plan && m.taskId) byTask.set(m.taskId, m);
    const rootOf = (m: ChatMessage): string => {
      let cur = m;
      const seen = new Set<string>();
      while (cur.plan?.parentTaskId && byTask.has(cur.plan.parentTaskId) && !seen.has(cur.plan.parentTaskId)) { seen.add(cur.plan.parentTaskId); cur = byTask.get(cur.plan.parentTaskId)!; }
      return cur.taskId!;
    };
    const root = rootOf(msg);
    return [...byTask.values()].filter(m => rootOf(m) === root)
      .map(m => ({ version: m.plan!.version, taskId: m.taskId!, status: m.plan!.status }))
      .sort((a, b) => a.version - b.version);
  }

  jumpToTask(taskId: string): void {
    const el = this.messagesArea()?.nativeElement.querySelector(`[data-task-id="${CSS.escape(taskId)}"]`) as HTMLElement | null;
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  scrollToBottom(behavior: ScrollBehavior = 'smooth'): void {
    setTimeout(() => {
      this.messagesEnd()?.nativeElement.scrollIntoView({ behavior, block: 'end' });
    }, 100);
  }

  // A new message while the user is at the bottom: show it, but never scroll past the
  // start of a reply taller than the window (a long answer, an approval card): the view
  // stops at the agent's avatar and the user scrolls on from there.
  private scrollToLatest(): void {
    setTimeout(() => {
      const area = this.messagesArea()?.nativeElement;
      const rows = area?.querySelectorAll('.msg-row');
      const last = rows?.[rows.length - 1] as HTMLElement | undefined;
      if (area && last && last.getBoundingClientRect().height > area.clientHeight) {
        last.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        this.messagesEnd()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }, 100);
  }

  // Whether the message list is scrolled close to the latest message.
  private isNearBottom(): boolean {
    const el = this.messagesArea()?.nativeElement;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 240;
  }

  // Toggle the floating button based on how far the user is from the bottom.
  onMessagesScroll(): void {
    const el = this.messagesArea()?.nativeElement;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    this.showScrollDown.set(distanceFromBottom > 240);
  }

  // Copy button on rendered code blocks (event delegation: the code HTML is
  // injected via [innerHTML], so there are no per-button Angular listeners).
  onMessagesClick(ev: MouseEvent): void {
    const btn = (ev.target as HTMLElement).closest('.code-copy') as HTMLElement | null;
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('.code-pre code') as HTMLElement | null;
    if (!code) return;
    navigator.clipboard.writeText(code.innerText).then(() => {
      btn.classList.add('copied');
      setTimeout(() => btn.classList.remove('copied'), 1500);
    }).catch(() => {});
  }

  // URLs the agent's tools opened ("read") or were shown in search results ("found").
  // Links an agent's reply gives, checked against what it actually opened or saw: its own
  // task's sources and seen addresses, those of earlier replies in this chat, and any
  // address the user wrote. Replies from before seenUrls existed are not checked.
  // The same check object is handed back while nothing it depends on changed: the history
  // poll brings new arrays every couple of seconds, and a new object would make the
  // markdown pipe render the reply again, which wipes the user's text selection.
  private linkChecks = new Map<string, { sig: string; check: LinkCheck }>();
  linkCheck(msg: ChatMessage): LinkCheck | null {
    const meta = msg.resultMeta as Record<string, unknown> | undefined;
    if (msg.role !== 'assistant' || !Array.isArray(meta?.['seenUrls'])) return null;
    const all = this.messages;
    const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    const parts: string[] = [];
    for (const m of all) {
      const mm = m.resultMeta as Record<string, unknown> | undefined;
      parts.push(m.role === 'user' ? `${m.id}:${(m.content || '').length}` : `${m.id}:${len(mm?.['sources'])}:${len(mm?.['seenUrls'])}`);
      if (m.id === msg.id) break;
    }
    const label = this.translate.instant('chat.linkUnverified');
    const sig = label + '|' + parts.join('|');
    const cached = this.linkChecks.get(msg.id);
    if (cached && cached.sig === sig) return cached.check;
    const known = new Set<string>();
    const add = (u: unknown) => { if (typeof u === 'string') { const k = linkKey(u); if (k) known.add(k); } };
    for (const m of all) {
      const mm = m.resultMeta as Record<string, unknown> | undefined;
      if (m.role === 'user') for (const u of (m.content || '').match(/https?:\/\/[^\s<>"'`)\]}]+/g) ?? []) add(u);
      if (m.role === 'assistant') {
        for (const s of (Array.isArray(mm?.['sources']) ? mm!['sources'] as { url?: string }[] : [])) add(s?.url);
        for (const u of (Array.isArray(mm?.['seenUrls']) ? mm!['seenUrls'] as string[] : [])) add(u);
      }
      if (m.id === msg.id) break;
    }
    const check: LinkCheck = { known, label };
    this.linkChecks.set(msg.id, { sig, check });
    return check;
  }

  /** Tools the answer names although the task never called them (the worker stores them with the result). */
  namedNotCalled(msg: ChatMessage): string[] {
    const raw = (msg.resultMeta as Record<string, unknown> | undefined)?.['toolsNamedNotCalled'];
    if (!Array.isArray(raw)) return [];
    return raw.filter((n): n is string => typeof n === 'string' && /^[\w.:-]{1,80}$/.test(n)).slice(0, 8);
  }

  /** Connections the user asked for by name that the answer names although none of their tools was called. */
  connectionsNotCalled(msg: ChatMessage): string[] {
    const raw = (msg.resultMeta as Record<string, unknown> | undefined)?.['connectionsNamedNotCalled'];
    if (!Array.isArray(raw)) return [];
    return raw.filter((n): n is string => typeof n === 'string' && /^[^\n\r<>`\[\]]{3,60}$/.test(n)).slice(0, 4);
  }

  /** Addresses read in an earlier request that the answer cites although this request opened no page. */
  linksNotOpened(msg: ChatMessage): string[] {
    const raw = (msg.resultMeta as Record<string, unknown> | undefined)?.['linksCitedNotOpened'];
    if (!Array.isArray(raw)) return [];
    return raw.filter((n): n is string => typeof n === 'string' && /^https?:\/\/[^\s<>"'`\\\[\]]{3,300}$/.test(n)).slice(0, 4);
  }

  /** The image was made from the user's message as written: the model wrote no prompt for the engine (the worker says so in the result). */
  imageFromRequestText(msg: ChatMessage): boolean {
    return (msg.resultMeta as Record<string, unknown> | undefined)?.['imageFromRequestText'] === true;
  }

  sources(msg: ChatMessage): { url: string; title?: string; kind: string; host: string; via?: string }[] {
    const raw = (msg.resultMeta as Record<string, unknown> | undefined)?.['sources'];
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((s): s is { url: string; title?: string; kind?: string; via?: string } => !!s && typeof (s as any).url === 'string' && /^https?:\/\//i.test((s as any).url))
      .map(s => {
        let host = '';
        try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* keep empty */ }
        return { url: s.url, title: s.title, kind: s.kind ?? 'found', host , via: s.via };
      });
  }

  hasImage(msg: ChatMessage): boolean {
    const meta = msg.resultMeta as Record<string, unknown> | undefined;
    return !!meta?.['imageUrl'];
  }

  getImageUrl(msg: ChatMessage): string {
    const meta = msg.resultMeta as Record<string, unknown>;
    return this.api.storageUrl(meta['imageUrl'] as string);
  }

  /**
   * The 3D models this reply delivered (binary glTF, the one format the viewer draws).
   * The list comes from the task's stored result: each entry is checked again here, since
   * a path ends up in a URL.
   */
  modelFiles(msg: ChatMessage): ResultFile[] {
    return this.resultFiles(msg).filter((f) => f.kind === 'model' && /\.glb$/i.test(f.name)).slice(0, 8);
  }

  /** The images and videos this reply delivered, in the formats a browser shows. */
  mediaFiles(msg: ChatMessage): ResultFile[] {
    return this.resultFiles(msg).filter((f) =>
      (f.kind === 'image' && /\.(png|jpe?g|webp|gif)$/i.test(f.name)) || (f.kind === 'video' && /\.(mp4|webm)$/i.test(f.name)),
    ).slice(0, 12);
  }

  /** Every other file this reply delivered (a document, a sound, a model the viewer does not draw): name, size and download. */
  otherFiles(msg: ChatMessage): ResultFile[] {
    const shown = new Set([...this.modelFiles(msg), ...this.mediaFiles(msg)].map((f) => f.path));
    return this.resultFiles(msg).filter((f) => !shown.has(f.path) && ['file', 'audio', 'model', 'image', 'video'].includes(f.kind)).slice(0, 12);
  }

  /** The tables, lists and charts this reply's tools handed the chat (result-views.ts), checked again. */
  resultViews(msg: ChatMessage): ResultViewData[] {
    const views = (msg.resultMeta as Record<string, unknown> | undefined)?.['views'];
    if (!Array.isArray(views)) return [];
    return views.slice(0, 6).map(asResultView).filter((v): v is ResultViewData => !!v);
  }

  private resultFiles(msg: ChatMessage): ResultFile[] {
    const files = (msg.resultMeta as Record<string, unknown> | undefined)?.['files'];
    if (!Array.isArray(files)) return [];
    return files.filter((f): f is ResultFile =>
      !!f && typeof f === 'object' && typeof f.kind === 'string'
      && typeof f.name === 'string'
      && typeof f.path === 'string' && /^results\/[A-Za-z0-9-]+\/[^\\/]+$/.test(f.path) && !f.path.includes('..')
      && typeof f.size === 'number' && f.size >= 0,
    );
  }

  // ── Media viewer: video, download + lightbox ──
  lightboxUrl = signal<string | null>(null);

  hasVideo(msg: ChatMessage): boolean {
    const meta = msg.resultMeta as Record<string, unknown> | undefined;
    return !!meta?.['videoUrl'];
  }

  getVideoUrl(msg: ChatMessage): string {
    const meta = msg.resultMeta as Record<string, unknown>;
    return this.api.storageUrl(meta['videoUrl'] as string);
  }

  downloadImage(msg: ChatMessage): Promise<void> {
    const url = this.getImageUrl(msg);
    return this.downloadFile(url, 'Imagen', this.suggestedName(msg, url, 'png'));
  }

  downloadVideo(msg: ChatMessage): Promise<void> {
    const url = this.getVideoUrl(msg);
    return this.downloadFile(url, 'Video', this.suggestedName(msg, url, 'mp4'));
  }

  // "YYYY-MM-DD-HHmm-<prompt resumido>.<ext>" — date first so downloads sort
  // chronologically when the user keeps the suggested name.
  private suggestedName(msg: ChatMessage, url: string, fallbackExt: string): string {
    const ts = msg.timestamp ? new Date(msg.timestamp) : new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${ts.getFullYear()}-${pad(ts.getMonth() + 1)}-${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}`;
    const ext = (url.split('.').pop() || fallbackExt).toLowerCase();

    const skip = new Set(['dibuja', 'dibujame', 'pinta', 'ilustra', 'genera', 'generame', 'crea', 'creame',
      'haz', 'hazme', 'anima', 'una', 'un', 'unos', 'unas', 'el', 'la', 'los', 'las', 'de', 'del', 'en',
      'con', 'para', 'por', 'que', 'al', 'y', 'o', 'u', 'e', 'imagen', 'video', 'vídeo', 'foto',
      'draw', 'generate', 'create', 'make', 'a', 'an', 'the', 'of', 'image', 'picture']);
    const slug = (this.promptFor(msg) || '')
      .toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9\s-]/g, ' ')
      .trim().split(/\s+/)
      .filter(w => w && !skip.has(w))
      .slice(0, 6)
      .join('-');

    return slug ? `${stamp}-${slug}.${ext}` : `${stamp}.${ext}`;
  }

  // The generation prompt lives in the user bubble of the same task
  private promptFor(msg: ChatMessage): string {
    return this.messages.find(m => m.taskId === msg.taskId && m.role === 'user')?.content ?? '';
  }

  private async downloadFile(url: string, description: string, fileName: string): Promise<void> {
    try {
      const res = await fetch(url);
      const blob = await res.blob();

      // File System Access API (Chrome/Edge): "Save as" dialog so the user
      // picks the destination. Not available in Firefox/Safari → fallback.
      const picker = (window as any).showSaveFilePicker;
      if (picker) {
        try {
          const ext = (fileName.split('.').pop() || 'bin').toLowerCase();
          const kind = description === 'Video' ? 'video' : 'image';
          const mime = blob.type || `${kind}/${ext === 'jpg' ? 'jpeg' : ext}`;
          const handle = await picker.call(window, {
            suggestedName: fileName,
            types: [{ description, accept: { [mime]: ['.' + ext] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return;
        } catch (err: any) {
          if (err?.name === 'AbortError') return; // user cancelled the dialog
          // any other failure → plain download below
        }
      }

      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(url, '_blank');
    }
  }

  openLightbox(msg: ChatMessage): void {
    this.lightboxUrl.set(this.getImageUrl(msg));
  }

  closeLightbox(): void {
    this.lightboxUrl.set(null);
  }

  trackTab(_: number, tab: ChatTab): string { return tab.id; }
  trackMsg(_: number, msg: ChatMessage): string { return msg.id; }
}
