import { Component, OnDestroy, OnInit, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Subscription, catchError, EMPTY, interval, switchMap } from 'rxjs';
import { ApiService, Project, ProjectAcceptResult, ProjectChange, ProjectDetail, ProjectInitPreview } from '../../services/api.service';
import { AgentsService } from '../../services/agents.service';
import { ChatService } from '../../services/chat.service';
import { IconComponent } from '../../components/icon/icon.component';
import { ChatComponent } from '../chat/chat.component';
import { CodeEditorComponent } from '../../components/code-editor/code-editor.component';
import { OpenFile, ProjectFilesService } from '../../services/project-files.service';
import { ThemeService } from '../../services/theme.service';

/** One line of the file tree as it is drawn: a folder (open or not) or a file. */
interface TreeRow {
  path: string;
  name: string;
  depth: number;
  dir: boolean;
  open?: boolean;
  /** A file the agent changed; for a folder, whether something inside it changed. */
  state?: ProjectChange['state'];
  changed?: boolean;
}

interface DiffLine { kind: 'add' | 'del' | 'hunk' | 'ctx'; text: string }

interface TreeNode { dirs: Map<string, TreeNode>; files: string[] }

const ACTIVE_KEY = 'hydra_project_active';

// Projects: one tab per project. Each tab shows the project's files as the agent sees
// them, the project's own chat with its agent, and what the agent changed, waiting for
// the user to accept (one commit on their branch) or discard. The agent works on a copy
// of each repository; nothing reaches the user's folder before they accept.
@Component({
  selector: 'app-projects',
  standalone: true,
  imports: [FormsModule, TranslatePipe, IconComponent, ChatComponent, CodeEditorComponent],
  templateUrl: './projects.component.html',
  styleUrl: './projects.component.css',
})
export class ProjectsComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private chat = inject(ChatService);
  private translate = inject(TranslateService);
  agents = inject(AgentsService);

  projects = signal<Project[]>([]);
  loaded = signal(false);
  /** The installed Git's version; null when Git is not installed. */
  git = signal<string | null>(null);
  // The project the address names (the way back from an agent's profile) wins over the last one open.
  activeId = signal<string | null>(this.route.snapshot.queryParamMap.get('open') || this.stored());
  active = computed(() => this.projects().find(p => p.id === this.activeId()) ?? null);
  detail = signal<ProjectDetail | null>(null);

  // ── The tree ──
  files = signal<string[]>([]);
  treeTotal = signal(0);
  private openDirs = signal<ReadonlySet<string>>(new Set());
  private treeFor = '';

  // ── Changes ──
  selected = signal<string | null>(null);
  diff = signal<DiffLine[] | null>(null);
  diffCut = signal(false);
  diffNote = signal('');
  message = signal('');
  private messageTouched = false;
  working = signal<'' | 'accept' | 'discard'>('');
  results = signal<ProjectAcceptResult[]>([]);
  confirmDiscard = signal(false);

  // ── New project ──
  creating = signal(false);
  form = { name: '', folder: '', agentId: '', agentMemory: false };
  formError = signal('');
  saving = signal(false);

  // ── Settings, and the project's two files ──
  settingsOpen = signal(false);
  /**
   * In a window too narrow for the three columns, which one shows. Half a screen: the chat
   * stays, and beside it either the files or the panel (the changes, an open file). A quarter
   * or less: one of the three at a time. Wider, all three show and this is not used.
   */
  pane = signal<'chat' | 'files' | 'panel'>('chat');
  settings = { name: '', agentId: '', agentMemory: false, telegram: true, secrets: [] as string[], authorSource: 'git' as 'git' | 'key' | 'custom', authorKey: '', authorName: '', authorEmail: '' };
  settingsError = signal('');
  confirmDelete = signal(false);
  /** The folder of a deleted project's copy that could not be removed (a program has it open). */
  deleteLeftover = signal<string | null>(null);
  fileOpen = signal<'' | 'instructions' | 'memory'>('');
  fileText = signal('');
  /** HydraOps.md as it is on disk: what was read when it was opened, then what the last save wrote. Null until it is read. */
  fileLoaded = signal<string | null>(null);
  /** There is something to save: the text differs from the file. Not before the file is read, so an unread file is never overwritten. */
  fileEdited = computed(() => {
    const loaded = this.fileLoaded();
    // A text box gives every line end as one character, whatever the file has.
    const lines = (t: string) => t.replace(/\r\n/g, '\n');
    return loaded !== null && lines(this.fileText()) !== lines(loaded);
  });
  /** What the last save of HydraOps.md left: in force, an empty file, or why it was not written. */
  fileSaved = signal<'' | 'saved' | 'empty'>('');
  fileError = signal<{ key: string; detail?: string } | null>(null);
  /** The server's cap for HydraOps.md, which goes whole into every message of the project. */
  fileMax = signal(32 * 1024);
  /** Its size as the server counts it: UTF-8, line ends as one byte. */
  fileBytes = computed(() => new TextEncoder().encode(this.fileText().replace(/\r\n/g, '\n')).length);
  fileOver = computed(() => this.fileOpen() === 'instructions' && this.fileBytes() > this.fileMax());
  fileSize = computed(() => ({
    kb: this.kb(this.fileBytes()), max: this.kb(this.fileMax()),
    // A rough figure, to show what the text costs in every message.
    tokens: (Math.round(this.fileBytes() / 3.5 / 100) * 100).toLocaleString(),
    over: this.kb(Math.max(0, this.fileBytes() - this.fileMax())),
  }));
  private kb(bytes: number): string { return (Math.ceil(bytes / 102.4) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }); }
  initWorking = signal(false);
  initError = signal('');
  /** What making the folder a repository would do (see the card): asked once the card shows. */
  initPreview = signal<ProjectInitPreview | null>(null);
  private initPreviewFor = '';
  /** Write the .gitignore of the folder's kind first: the user can say no. */
  initGitignore = signal(true);
  initKinds = computed(() => (this.initPreview()?.kinds ?? []).map(k => k.title).join(' + '));
  /** The first commit as the card's choices stand now. */
  initCount = computed(() => {
    const p = this.initPreview();
    if (!p) return null;
    const c = p.withGitignore && this.initGitignore() ? p.withGitignore : p.plain;
    if (c.files === null) return null;
    return { files: c.files, more: c.more, large: c.files >= p.large, top: c.top.map(t => `${t.name} (${t.files.toLocaleString()})`).join(', '), shown: c.files.toLocaleString() + (c.more ? '+' : '') };
  });

  // ── The editor: the files opened from the tree, each in its own tab of the right panel ──
  private filesStore = inject(ProjectFilesService);
  theme = inject(ThemeService);
  openFiles = signal<OpenFile[]>([]);
  /** 'changes', or the path of the open file in front. */
  rightTab = signal<string>('changes');
  /** The file whose tab the user asked to close while it has unsaved edits. */
  closing = signal<string | null>(null);
  copied = signal<string | null>(null);
  dirtyCount = computed(() => this.openFiles().filter(f => f.dirty).length);
  private editors = viewChildren(CodeEditorComponent);
  private wasBusy = false;
  /** The project whose open files `openFiles` holds. */
  private filesShownFor: string | null = null;

  private poll?: Subscription;
  /** The chat that was open in the Chat view, given back on leaving. */
  private previousTab = 'main';
  private changesKey = '';

  ngOnInit(): void {
    // The address said which project to open; it has done its part, and a reload should not insist on it.
    if (this.route.snapshot.queryParamMap.has('open')) this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    const tab = this.chat.activeTab();
    this.previousTab = tab.startsWith('project:') ? 'main' : tab;
    this.load(true);
    this.poll = interval(4000).pipe(
      switchMap(() => { const id = this.activeId(); return id && this.active() ? this.api.getProject(id).pipe(catchError(() => EMPTY)) : EMPTY; }),
    ).subscribe(d => this.applyDetail(d));
  }

  ngOnDestroy(): void {
    this.keepOpenFiles();
    this.poll?.unsubscribe();
    this.chat.stopPolling();
    this.chat.activeTab.set(this.previousTab);
  }

  private stored(): string | null {
    try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
  }

  private load(first = false): void {
    this.api.getProjects().subscribe({
      next: r => {
        this.projects.set(r.projects);
        this.git.set(r.git);
        this.loaded.set(true);
        if (first) {
          const keep = r.projects.find(p => p.id === this.activeId()) ?? r.projects[0];
          if (keep) this.open(keep);
          else this.activeId.set(null);
        }
      },
      error: () => this.loaded.set(true),
    });
  }

  agentOf(p: Project | null) {
    return p ? this.agents.agents().find(a => a.id === p.agentId) ?? null : null;
  }
  /** Double click on the agent's avatar: its profile, which keeps the way back to this project. */
  openAgentProfile(p: Project): void {
    if (!this.agentOf(p)) return;
    this.router.navigate(['/agents'], { queryParams: { select: p.agentId, project: p.id } });
  }
  agentName(p: Project | null): string {
    return this.agentOf(p)?.name ?? p?.agentId ?? '';
  }

  open(p: Project): void {
    this.keepOpenFiles();
    const kept = this.filesStore.load(p.id);
    // A file that was still being read when the view went away is simply not open.
    const files = kept.files.filter(f => !f.loading);
    this.openFiles.set(files);
    this.rightTab.set(kept.tab === 'changes' || files.some(f => f.path === kept.tab) ? kept.tab : 'changes');
    this.filesShownFor = p.id;
    this.closing.set(null);
    this.wasBusy = false;
    this.creating.set(false);
    this.settingsOpen.set(false);
    this.fileOpen.set('');
    this.activeId.set(p.id);
    try { localStorage.setItem(ACTIVE_KEY, p.id); } catch { /* storage unavailable */ }
    this.detail.set(null);
    this.files.set([]);
    this.selected.set(null);
    this.diff.set(null);
    this.results.set([]);
    this.message.set('');
    this.messageTouched = false;
    this.confirmDiscard.set(false);
    this.changesKey = '';
    const agent = this.agentOf(p);
    this.chat.setChannelAgent(p.channel, { id: p.agentId, label: agent?.name ?? p.agentId, avatarUrl: agent?.avatarUrl });
    this.chat.switchTab(p.channel);
    this.api.getProject(p.id).subscribe({ next: d => this.applyDetail(d), error: () => {} });
  }

  private applyDetail(d: ProjectDetail): void {
    if (d.project.id !== this.activeId()) return;
    this.detail.set(d);
    this.loadInitPreview(d);
    this.projects.update(list => list.map(p => (p.id === d.project.id ? d.project : p)));
    // The commit's message offered is the agent's own line for its change, and follows it while
    // the agent keeps working; once the user writes in the box, the box is theirs.
    if (!this.messageTouched && d.changes.length) this.message.set(d.suggestedMessage ?? '');
    const key = d.changes.map(c => `${c.state}:${c.path}:${c.added}:${c.removed}`).join('|') + `#${d.repos.length}`;
    // The agent just finished, or what is pending changed: the open files are read again.
    const finished = this.wasBusy && !d.busy;
    this.wasBusy = d.busy;
    if (finished || (key !== this.changesKey && this.changesKey !== '')) this.syncOpenFiles();
    if (key === this.changesKey && this.treeFor === d.project.id) return;
    this.changesKey = key;
    this.loadTree(d);
    // What is shown follows what is pending: a file that is no longer changed closes.
    const sel = this.selected();
    if (sel && !d.changes.some(c => c.path === sel)) { this.selected.set(null); this.diff.set(null); }
    else if (sel) this.showDiff(sel);
    if (!d.changes.length) { this.confirmDiscard.set(false); if (!this.messageTouched) this.message.set(''); }
  }

  private loadTree(d: ProjectDetail): void {
    const id = d.project.id;
    this.api.getProjectTree(id).subscribe({
      next: t => {
        if (id !== this.activeId()) return;
        this.files.set(t.files);
        this.treeTotal.set(t.total);
        const open = new Set(this.treeFor === id ? this.openDirs() : t.roots);
        // The folders that hold a change are opened, so the change is in sight.
        for (const c of d.changes) {
          const segs = c.path.split('/');
          for (let i = 1; i < segs.length; i++) open.add(segs.slice(0, i).join('/'));
        }
        this.openDirs.set(open);
        this.treeFor = id;
      },
      error: () => {},
    });
  }

  /** The tree as rows: folders first, each level in order; a deleted file still shows, struck through. */
  rows = computed<TreeRow[]>(() => {
    const changes = new Map((this.detail()?.changes ?? []).map(c => [c.path, c.state]));
    const all = new Set(this.files());
    for (const [p, s] of changes) if (s === 'deleted') all.add(p);
    const root: TreeNode = { dirs: new Map(), files: [] };
    for (const p of all) {
      const segs = p.split('/');
      let at = root;
      for (const s of segs.slice(0, -1)) {
        if (!at.dirs.has(s)) at.dirs.set(s, { dirs: new Map(), files: [] });
        at = at.dirs.get(s)!;
      }
      at.files.push(segs[segs.length - 1]);
    }
    const changedDirs = new Set<string>();
    for (const p of changes.keys()) {
      const segs = p.split('/');
      for (let i = 1; i < segs.length; i++) changedDirs.add(segs.slice(0, i).join('/'));
    }
    const open = this.openDirs();
    const out: TreeRow[] = [];
    const walk = (node: TreeNode, base: string, depth: number) => {
      for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
        const path = base ? `${base}/${name}` : name;
        const isOpen = open.has(path);
        out.push({ path, name, depth, dir: true, open: isOpen, changed: changedDirs.has(path) });
        if (isOpen) walk(node.dirs.get(name)!, path, depth + 1);
      }
      for (const name of node.files.sort((a, b) => a.localeCompare(b))) {
        const path = base ? `${base}/${name}` : name;
        out.push({ path, name, depth, dir: false, state: changes.get(path) });
      }
    };
    walk(root, '', 0);
    return out;
  });

  clickRow(row: TreeRow): void {
    if (row.dir) {
      const next = new Set(this.openDirs());
      if (next.has(row.path)) next.delete(row.path); else next.add(row.path);
      this.openDirs.set(next);
    } else if (row.state === 'deleted') {
      // Nothing to open: what is left of it is its diff.
      this.pane.set('panel');
      this.rightTab.set('changes');
      this.showDiff(row.path);
    } else {
      this.openInEditor(row.path);
    }
  }

  // ── Changes ──
  totals = computed(() => {
    let added = 0, removed = 0;
    for (const c of this.detail()?.changes ?? []) { added += c.added ?? 0; removed += c.removed ?? 0; }
    return { added, removed };
  });

  showDiff(path: string): void {
    const id = this.activeId();
    if (!id) return;
    this.selected.set(path);
    this.api.getProjectDiff(id, path).subscribe({
      next: r => {
        if (this.selected() !== path) return;
        const lines: DiffLine[] = [];
        let started = false, binary = false;
        for (const l of r.diff.split('\n')) {
          if (/^Binary files /.test(l) || /^GIT binary patch/.test(l)) binary = true;
          if (l.startsWith('@@')) { started = true; lines.push({ kind: 'hunk', text: l }); continue; }
          if (!started || l.startsWith('\\ No newline')) continue;
          lines.push({ kind: l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx', text: l.slice(1) });
        }
        while (lines.length && lines[lines.length - 1].kind === 'ctx' && !lines[lines.length - 1].text) lines.pop();
        this.diff.set(lines);
        this.diffCut.set(r.cut);
        this.diffNote.set(binary ? 'projects.changes.binary' : !lines.length ? 'projects.changes.emptyDiff' : '');
      },
      error: () => { this.diff.set([]); this.diffNote.set('projects.changes.diffFailed'); },
    });
  }

  closeDiff(): void {
    this.selected.set(null);
    this.diff.set(null);
  }

  onMessage(text: string): void {
    this.messageTouched = true;
    this.message.set(text);
  }

  accept(): void {
    const id = this.activeId();
    if (!id || this.working()) return;
    this.working.set('accept');
    this.results.set([]);
    this.api.acceptProjectChanges(id, this.message().trim()).subscribe({
      next: r => {
        this.working.set('');
        this.results.set(r.results.filter(x => !x.ok || x.commit));
        if (r.results.every(x => x.ok)) { this.message.set(''); this.messageTouched = false; }
        this.refresh();
      },
      error: err => {
        this.working.set('');
        this.results.set([{ prefix: '', ok: false, reason: 'git', detail: err?.error?.error === 'agent_working' ? this.translate.instant('projects.changes.busy') : '' }]);
      },
    });
  }

  discard(paths?: string[]): void {
    const id = this.activeId();
    if (!id || this.working()) return;
    this.working.set('discard');
    this.results.set([]);
    this.api.discardProjectChanges(id, paths).subscribe({
      next: () => { this.working.set(''); this.confirmDiscard.set(false); this.refresh(); },
      error: () => { this.working.set(''); this.confirmDiscard.set(false); },
    });
  }

  private refresh(): void {
    if (this.serverLogOf()) this.loadServerLog();
    const id = this.activeId();
    if (id) this.api.getProject(id).subscribe({ next: d => this.applyDetail(d), error: () => {} });
  }

  reasonText(r: ProjectAcceptResult): string {
    return this.translate.instant(`projects.changes.refused.${r.reason ?? 'git'}`);
  }

  // ── New project ──
  startCreating(): void {
    this.form = { name: '', folder: '', agentId: this.agents.agents()[0]?.id ?? '', agentMemory: false };
    this.formError.set('');
    this.creating.set(true);
  }

  /** The agent the form names: the one chosen, or the first of the list (what the closed select shows). */
  formAgent(): string {
    return this.form.agentId || this.agents.agents()[0]?.id || '';
  }

  cancelCreating(): void {
    this.creating.set(false);
  }

  create(): void {
    if (this.saving()) return;
    this.formError.set('');
    if (!this.form.name.trim()) { this.formError.set('projects.new.error.name_required'); return; }
    if (!this.form.folder.trim()) { this.formError.set('projects.new.error.not_absolute'); return; }
    const agentId = this.formAgent();
    if (!agentId) { this.formError.set('projects.new.error.agent_not_found'); return; }
    this.saving.set(true);
    this.api.createProject({ name: this.form.name, folder: this.form.folder.trim(), agentId, agentMemory: this.form.agentMemory }).subscribe({
      next: r => {
        this.saving.set(false);
        this.projects.update(list => [...list, r.project]);
        this.open(r.project);
      },
      error: err => {
        this.saving.set(false);
        const e = err?.error ?? {};
        const code = e.error === 'invalid_folder' ? e.reason : e.error;
        const key = `projects.new.error.${code}`;
        this.formError.set(this.translate.instant(key) === key ? 'projects.new.error.unknown' : key);
      },
    });
  }

  // ── Servers: the project's programs that are kept running ──
  /** The servers worth showing: the ones running, and the last one that ended (to read why). */
  servers = computed(() => {
    const all = this.detail()?.servers ?? [];
    const running = all.filter(s => s.status === 'running');
    const ended = all.filter(s => s.status !== 'running').sort((a, b) => (b.stoppedAt ?? '').localeCompare(a.stoppedAt ?? '')).slice(0, running.length ? 0 : 1);
    return [...running, ...ended];
  });
  /** The server whose output is open, and that output. */
  serverLogOf = signal<string | null>(null);
  serverLogText = signal('');
  stoppingServer = signal<string | null>(null);

  toggleServerLog(name: string): void {
    if (this.serverLogOf() === name) { this.serverLogOf.set(null); return; }
    this.serverLogOf.set(name);
    this.serverLogText.set('');
    this.loadServerLog();
  }

  private loadServerLog(): void {
    const p = this.active(); const name = this.serverLogOf();
    if (!p || !name) return;
    this.api.projectServerLog(p.id, name, 60).subscribe({
      next: r => { if (this.serverLogOf() === name) this.serverLogText.set(r.text); },
      error: () => { if (this.serverLogOf() === name) this.serverLogText.set(''); },
    });
  }

  stopServer(name: string): void {
    const p = this.active();
    if (!p || this.stoppingServer()) return;
    this.stoppingServer.set(name);
    this.api.stopProjectServer(p.id, name).subscribe({
      next: () => { this.stoppingServer.set(null); this.refresh(); },
      error: () => { this.stoppingServer.set(null); this.refresh(); },
    });
  }

  toggleSecret(file: string, on: boolean): void {
    const set = new Set(this.settings.secrets);
    if (on) set.add(file); else set.delete(file);
    this.settings.secrets = [...set];
  }

  // ── Settings ──
  openSettings(): void {
    const p = this.active();
    if (!p) return;
    this.pane.set('panel');
    this.settings = { name: p.name, agentId: p.agentId, agentMemory: p.agentMemory, telegram: p.telegramApprovals !== false, secrets: [...(this.detail()?.secrets?.chosen ?? [])],
      authorSource: p.commitAuthor?.source ?? 'git', authorKey: p.commitAuthor?.key ?? '',
      authorName: p.commitAuthor?.source === 'custom' ? p.commitAuthor.name : '', authorEmail: p.commitAuthor?.source === 'custom' ? p.commitAuthor.email : '',
    };
    // An author saved from a key the agent no longer works with: the panel shows the agent's key, the one a save would set.
    const keys = this.detail()?.author?.keys ?? [];
    if (this.settings.authorSource === 'key' && keys.length && !keys.some((k) => k.id === this.settings.authorKey)) this.settings.authorKey = keys[0].id;
    this.settingsError.set('');
    this.confirmDelete.set(false);
    this.fileOpen.set('');
    this.settingsOpen.set(true);
  }

  /**
   * The question and its two buttons take the place of the Delete button, at the very end of
   * the settings: they are longer than it, so they are brought into view, or pressing Delete
   * looks as if it did nothing. The focus goes to Cancel, the answer that changes nothing.
   */
  askDelete(): void {
    this.confirmDelete.set(true);
    this.showDeleteZone('project-delete-cancel');
  }
  cancelDelete(): void {
    this.confirmDelete.set(false);
    this.showDeleteZone('project-delete-ask');
  }
  private showDeleteZone(focusId: string): void {
    // After the view has drawn what the signal changed.
    setTimeout(() => {
      const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.getElementById('project-delete-zone')?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
      document.getElementById(focusId)?.focus({ preventScroll: true });
    });
  }

  saveSettings(): void {
    const p = this.active();
    if (!p) return;
    const s = this.settings;
    // The author is sent only when the user changed it: one taken from a key is asked from GitHub again each time it is saved.
    const was = p.commitAuthor;
    const authorChanged = s.authorSource !== (was?.source ?? 'git')
      || (s.authorSource === 'key' && s.authorKey !== (was?.key ?? ''))
      || (s.authorSource === 'custom' && (s.authorName.trim() !== (was?.name ?? '') || s.authorEmail.trim() !== (was?.email ?? '')));
    const commitAuthor = !authorChanged ? undefined
      : s.authorSource === 'key' ? { source: 'key' as const, key: s.authorKey }
      : s.authorSource === 'custom' ? { source: 'custom' as const, name: s.authorName.trim(), email: s.authorEmail.trim() }
      : { source: 'git' as const };
    this.api.updateProject(p.id, { name: s.name, agentId: s.agentId, agentMemory: s.agentMemory, telegramApprovals: s.telegram, serverSecrets: s.secrets, ...(commitAuthor ? { commitAuthor } : {}) }).subscribe({
      next: r => {
        this.settingsOpen.set(false);
        this.projects.update(list => list.map(x => (x.id === p.id ? r.project : x)));
        const agent = this.agentOf(r.project);
        this.chat.setChannelAgent(r.project.channel, { id: r.project.agentId, label: agent?.name ?? r.project.agentId, avatarUrl: agent?.avatarUrl });
        this.refresh();
      },
      error: err => {
        const code = err?.error?.error;
        this.settingsError.set(['invalid_author', 'author_key_not_agents', 'author_key_missing', 'author_key_rejected', 'author_key_unreachable', 'author_not_written'].includes(code)
          ? `projects.author.error.${code}`
          : `projects.new.error.${code === 'name_required' ? 'name_required' : code === 'agent_not_found' ? 'agent_not_found' : 'unknown'}`);
      },
    });
  }

  /** Choosing "a GitHub key" starts on the first key there is. */
  authorSourceChanged(): void {
    if (this.settings.authorSource === 'key' && !this.settings.authorKey) this.settings.authorKey = this.detail()?.author?.keys?.[0]?.id ?? '';
  }

  remove(): void {
    const p = this.active();
    if (!p) return;
    const pending = (this.detail()?.changes.length ?? 0) > 0;
    this.api.deleteProject(p.id, pending).subscribe({
      next: r => {
        this.settingsOpen.set(false);
        this.deleteLeftover.set(r?.leftover || null);
        const rest = this.projects().filter(x => x.id !== p.id);
        this.projects.set(rest);
        this.detail.set(null);
        this.filesStore.forget(p.id);
        this.openFiles.set([]);
        this.rightTab.set('changes');
        if (rest[0]) this.open(rest[0]);
        else { this.activeId.set(null); try { localStorage.removeItem(ACTIVE_KEY); } catch { /* storage unavailable */ } }
      },
      error: err => this.settingsError.set(err?.error?.error === 'agent_working' ? 'projects.changes.busy' : 'projects.new.error.unknown'),
    });
  }

  // ── The project's two files ──
  openFile(which: 'instructions' | 'memory'): void {
    const p = this.active();
    if (!p) return;
    this.pane.set('panel');
    this.settingsOpen.set(false);
    this.fileSaved.set('');
    this.fileError.set(null);
    this.fileText.set('');
    this.fileLoaded.set(null);
    this.fileOpen.set(which);
    if (which === 'instructions') {
      this.api.getProjectInstructions(p.id).subscribe({
        next: r => { if (this.fileOpen() === which) { this.fileText.set(r.text); this.fileLoaded.set(r.text); if (r.maxBytes) this.fileMax.set(r.maxBytes); } },
        error: () => {},
      });
    } else {
      this.api.getProjectMemory(p.id).subscribe({ next: r => { if (this.fileOpen() === which) this.fileText.set(r.text); }, error: () => {} });
    }
  }

  saveInstructions(): void {
    const p = this.active();
    if (!p) return;
    this.fileSaved.set('');
    this.fileError.set(null);
    if (this.fileOver()) { this.fileError.set({ key: 'projects.instructions.tooLong' }); return; }
    if (!this.fileEdited()) return;
    const text = this.fileText();
    this.api.saveProjectInstructions(p.id, text).subscribe({
      next: r => {
        // What is on disk now: Save waits for the next edit.
        if (this.active()?.id === p.id && this.fileOpen() === 'instructions') this.fileLoaded.set(text);
        const left = r.state === 'none' ? 'empty' : 'saved';
        this.fileSaved.set(left);
        this.refresh();
        // The note about an empty file stays: it says the agent gets no instructions.
        if (left === 'saved') setTimeout(() => { if (this.fileSaved() === 'saved') this.fileSaved.set(''); }, 2500);
      },
      // Said, not swallowed: a text over the cap, a folder that is gone, a file that is not a plain file.
      error: (e: any) => {
        const body = e?.error ?? {};
        if (body.error === 'too_long') { if (body.maxBytes) this.fileMax.set(body.maxBytes); this.fileError.set({ key: 'projects.instructions.tooLong' }); }
        else this.fileError.set({ key: 'projects.instructions.notSaved', detail: typeof body.detail === 'string' ? body.detail : '' });
      },
    });
  }

  acceptInstructions(): void {
    const p = this.active();
    if (!p) return;
    this.api.acceptProjectInstructions(p.id).subscribe({ next: () => this.refresh(), error: () => {} });
  }

  /** A folder that is not a repository yet (or has no commit): make it one from here. */
  /** The card that offers to make the folder a repository asks once what that would do. */
  private loadInitPreview(d: ProjectDetail): void {
    const offered = (d.problems ?? []).some(b => this.canInit(b.code, b.prefix));
    if (!offered) { this.initPreviewFor = ''; this.initPreview.set(null); return; }
    if (this.initPreviewFor === d.project.id) return;
    this.initPreviewFor = d.project.id;
    this.initPreview.set(null);
    this.initGitignore.set(true);
    this.api.getProjectInitPreview(d.project.id).subscribe({
      next: p => { if (this.initPreviewFor === d.project.id) this.initPreview.set(p); },
      error: () => { if (this.initPreviewFor === d.project.id) this.initPreviewFor = ''; },
    });
  }

  initRepository(commitAll: boolean): void {
    const p = this.active();
    if (!p || this.initWorking()) return;
    this.initWorking.set(true);
    this.initError.set('');
    this.api.initProjectRepository(p.id, commitAll, this.initGitignore()).subscribe({
      next: () => { this.initWorking.set(false); this.changesKey = ''; this.treeFor = ''; this.refresh(); },
      // What was asked may be half done (the .gitignore written, the commit refused): the card asks again what is left.
      error: err => { this.initWorking.set(false); this.initPreviewFor = ''; this.refresh(); this.initError.set(err?.error?.error === 'identity' ? 'projects.changes.refused.identity' : err?.error?.error === 'read_only' ? 'projects.problem.read_only' : 'projects.problem.initFailed'); },
    });
  }

  /** Whether one of the project's own files is already in the repository's history (ignoring it does not stop Git following it). */
  isTracked(file: string): boolean {
    return (this.detail()?.repos ?? []).some(r => (r.tracked ?? []).includes(file));
  }

  problemKey(code: string): string {
    return `projects.problem.${code}`;
  }
  /** Whether "make it a repository" answers this problem. */
  canInit(code: string, prefix: string): boolean {
    return !prefix && (code === 'no_repository' || code === 'no_commits');
  }

  // ── The editor ──
  fileName(path: string): string {
    return path.split('/').pop() ?? path;
  }

  private patchFile(path: string, patch: Partial<OpenFile>): void {
    this.openFiles.update(list => list.map(f => (f.path === path ? { ...f, ...patch } : f)));
  }

  private editorOf(path: string): CodeEditorComponent | undefined {
    return this.editors().find(e => e.path() === path);
  }

  /** Before the view (or this project's tab) goes away: what was typed and not saved is kept. */
  private keepOpenFiles(): void {
    const id = this.activeId();
    // Only what this view is showing is kept: before the first project opens there is nothing of its own to keep.
    if (!id || this.filesShownFor !== id) return;
    const files = this.openFiles().map(f => (f.dirty ? { ...f, draft: this.editorOf(f.path)?.value() ?? f.draft ?? f.text } : { ...f, draft: undefined }));
    this.filesStore.store(id, files, this.rightTab());
  }

  /** A file of the tree opens in a tab of the right panel (or comes to the front if it is open). */
  openInEditor(path: string): void {
    const id = this.activeId();
    if (!id) return;
    this.pane.set('panel');
    this.settingsOpen.set(false);
    this.fileOpen.set('');
    this.rightTab.set(path);
    if (this.openFiles().some(f => f.path === path)) return;
    this.openFiles.update(list => [...list, { path, text: '', hash: '', state: null, changedLines: [], source: '', loading: true, dirty: false, stale: false, saving: false }]);
    this.api.getProjectFile(id, path).subscribe({
      next: f => this.patchFile(path, { text: f.text, hash: f.hash, state: f.state, changedLines: f.changedLines, source: f.source, loading: false }),
      error: err => this.patchFile(path, { loading: false, error: this.fileProblem(err) }),
    });
  }

  private fileProblem(err: any): string {
    const code = String(err?.error?.error ?? '');
    return ['not_found', 'is_folder', 'too_large', 'binary', 'credentials', 'invalid_path'].includes(code) ? code : 'unknown';
  }

  markDirty(path: string): void {
    const f = this.openFiles().find(x => x.path === path);
    if (f && !f.dirty) this.patchFile(path, { dirty: true, saveError: undefined });
  }

  saveFile(path: string): void {
    const id = this.activeId();
    const f = this.openFiles().find(x => x.path === path);
    const editor = this.editorOf(path);
    if (!id || !f || !editor || !f.dirty || f.saving || this.detail()?.busy) return;
    const content = editor.value();
    this.patchFile(path, { saving: true, saveError: undefined });
    this.api.saveProjectFile(id, path, content, f.hash).subscribe({
      next: r => {
        this.patchFile(path, { saving: false, dirty: false, stale: false, draft: undefined, text: content, hash: r.hash });
        this.closing.set(null);
        this.refresh();
        this.refreshMarks(path);
      },
      error: err => {
        const code = err?.error?.error;
        this.patchFile(path, { saving: false, stale: code === 'changed' ? true : f.stale, saveError: code === 'changed' ? undefined : code === 'agent_working' ? 'projects.editor.readOnly' : 'projects.editor.saveFailed' });
      },
    });
  }

  /** After a save: the file's state and its changed lines, as the copy has them now. */
  private refreshMarks(path: string): void {
    const id = this.activeId();
    if (!id) return;
    this.api.getProjectFile(id, path).subscribe({
      next: f => { const cur = this.openFiles().find(x => x.path === path); if (cur && !cur.dirty && cur.hash === f.hash) this.patchFile(path, { state: f.state, changedLines: f.changedLines }); },
      error: () => {},
    });
  }

  /** Read the file again from the copy, dropping what was typed here. */
  reloadFile(path: string): void {
    const id = this.activeId();
    if (!id) return;
    this.api.getProjectFile(id, path).subscribe({
      next: f => {
        this.patchFile(path, { text: f.text, hash: f.hash, state: f.state, changedLines: f.changedLines, source: f.source, dirty: false, stale: false, draft: undefined, error: undefined, saveError: undefined });
        this.editorOf(path)?.setText(f.text, f.changedLines);
      },
      error: err => this.afterFileGone(path, err),
    });
  }

  private afterFileGone(path: string, err: any): void {
    if (err?.status !== 404) return;
    // The file is no longer in the copy (a discarded new file): its tab closes.
    this.openFiles.update(list => list.filter(f => f.path !== path));
    if (this.rightTab() === path) this.rightTab.set('changes');
  }

  /**
   * The copy changed (the agent worked, or changes were accepted or discarded): each open
   * file is read again. One with nothing unsaved takes the new text; one with unsaved
   * edits keeps them and says the file changed underneath.
   */
  private syncOpenFiles(): void {
    const id = this.activeId();
    if (!id) return;
    for (const open of this.openFiles()) {
      if (open.loading || open.error) continue;
      const path = open.path;
      this.api.getProjectFile(id, path).subscribe({
        next: f => {
          const cur = this.openFiles().find(x => x.path === path);
          if (!cur || this.activeId() !== id) return;
          if (f.hash === cur.hash) { this.patchFile(path, cur.dirty ? { state: f.state } : { state: f.state, changedLines: f.changedLines }); return; }
          if (cur.dirty) { this.patchFile(path, { stale: true }); return; }
          this.patchFile(path, { text: f.text, hash: f.hash, state: f.state, changedLines: f.changedLines });
          this.editorOf(path)?.setText(f.text, f.changedLines);
        },
        error: err => this.afterFileGone(path, err),
      });
    }
  }

  closeFile(path: string, ev: Event, force = false): void {
    ev.stopPropagation();
    const f = this.openFiles().find(x => x.path === path);
    if (f?.dirty && !force) { this.rightTab.set(path); this.closing.set(path); return; }
    this.closing.set(null);
    this.openFiles.update(list => list.filter(x => x.path !== path));
    if (this.rightTab() === path) this.rightTab.set('changes');
  }

  showDiffOf(path: string): void {
    this.rightTab.set('changes');
    this.showDiff(path);
  }

  /** The desktop app can show a file in the system's file manager; a browser cannot. */
  private readonly reveal = (window as unknown as { hydraDesktop?: { revealInFolder?: (target: string) => Promise<boolean> } }).hydraDesktop?.revealInFolder;
  readonly canReveal = typeof this.reveal === 'function';
  /** The file whose folder could not be shown, for a moment. */
  revealFailed = signal<string | null>(null);

  /** Shows the file in the user's own folder (their version, not the pending changes). */
  showInFolder(f: OpenFile): void {
    if (!this.reveal || !f.source) return;
    this.reveal(f.source).then(ok => {
      if (ok) return;
      this.revealFailed.set(f.path);
      setTimeout(() => this.revealFailed.set(null), 2500);
    }).catch(() => {});
  }

  /** The file's place in the user's own folder, to open it in their editor. */
  copyPath(f: OpenFile): void {
    navigator.clipboard.writeText(f.source).then(() => {
      this.copied.set(f.path);
      setTimeout(() => this.copied.set(null), 2000);
    }).catch(() => {});
  }

  stateLetter(state?: ProjectChange['state']): string {
    return state === 'added' ? 'A' : state === 'deleted' ? 'D' : state === 'modified' ? 'M' : '';
  }
}
