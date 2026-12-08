import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService, AppConfig, ChatGPTStatus, ModelOption } from '../../services/api.service';
import { groupModels, modelLabel } from '../../shared/model-groups';
import { IconComponent } from '../../components/icon/icon.component';
import { LmStudioPickerComponent } from '../../components/lmstudio-picker/lmstudio-picker.component';
import { LMSTUDIO_SMALL_CONTEXT, LmStudioService } from '../../services/lmstudio.service';

export interface DesktopSettings {
  closeToTray: boolean;
  launchAtLogin: boolean;
  startInTray: boolean;
  canLaunchAtLogin: boolean;
}

@Component({
  selector: 'app-config',
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet, TranslatePipe, IconComponent, LmStudioPickerComponent],
  templateUrl: './config.component.html',
  styleUrl: './config.component.css',
})
export class ConfigComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  translate = inject(TranslateService);

  readonly lms = inject(LmStudioService);
  config = signal<Partial<AppConfig>>({});
  models = signal<ModelOption[]>([]);
  // There is no Save button: each field is saved on its own, when a choice is made or when a
  // typed field is left. `stored` is what the server has; a field is sent when it differs.
  readonly stored = signal<Record<string, unknown>>({});
  // Per field: being saved, saved (for a moment) or failed (until it is saved).
  readonly fieldState = signal<Record<string, 'saving' | 'saved' | 'error'>>({});

  // Saved default model that no longer exists in the providers' lists (e.g. the
  // local LLM was renamed) — rendered as its own option so the select is never blank.
  missingModel = computed(() => {
    const dm = this.config().defaultModel;
    if (!dm) return null;
    return this.models().some(m => m.id === dm) ? null : dm;
  });

  // Same for the routing model (empty = the default model does the routing).
  missingRouterModel = computed(() => {
    const rm = this.config().routerModel;
    if (!rm) return null;
    return this.models().some(m => m.id === rm) ? null : rm;
  });

  // Sorted alphabetically by company so the grid stays readable as more are added.
  apiKeyFields = [
    { key: 'anthropicKey', label: 'Anthropic' },
    { key: 'deepseekKey', label: 'DeepSeek' },
    { key: 'glmKey', label: 'GLM (Z.ai)' },
    { key: 'geminiKey', label: 'Google Gemini' },
    { key: 'groqKey', label: 'Groq' },
    { key: 'kimiKey', label: 'Kimi (Moonshot)' },
    { key: 'leonardoKey', label: 'Leonardo AI' },
    { key: 'minimaxKey', label: 'MiniMax' },
    { key: 'mistralKey', label: 'Mistral' },
    { key: 'openaiKey', label: 'OpenAI' },
    { key: 'openrouterKey', label: 'OpenRouter' },
    { key: 'qwenKey', label: 'Qwen' },
    { key: 'xaiKey', label: 'xAI / Grok' },
  ];

  // LM Studio: the contexts offered, the model in use as it is in memory, whether it was loaded
  // with another context than the chosen one (it takes a reload), and whether its context is small.
  readonly lmsContexts = [8192, 16384, 32768, 65536, 131072];
  readonly lmsActive = computed(() => {
    const s = this.lms.state();
    return s?.models.find(m => m.key === s.active && m.loaded) ?? null;
  });
  readonly lmsNeedsReload = computed(() => {
    const m = this.lmsActive();
    const wanted = Number(this.config().lmstudioContext || 0);
    if (!m?.context || !wanted) return false;
    return m.context !== (m.maxContext && m.maxContext < wanted ? m.maxContext : wanted);
  });
  readonly lmsSmall = computed(() => {
    const m = this.lmsActive();
    return m?.context && m.context < LMSTUDIO_SMALL_CONTEXT ? m : null;
  });
  reloadLmStudio(): void {
    const m = this.lmsActive();
    if (m) this.lms.choose(m.key, undefined, true);
  }

  // Keys and tokens. One of these left empty deletes nothing: only its "Remove" button does.
  private readonly secrets = new Set([...this.apiKeyFields.map(f => f.key), 'localLlmKey', 'lmstudioKey']);

  // Strips the redundant "APIkey · Company:" prefix for display inside a group.
  modelLabel = modelLabel;

  // Models grouped by company, both companies and their models sorted A→Z.
  groupedModels = computed(() => groupModels(this.models()));

  // Desktop-only preferences (tray, start with the OS), served by the Electron
  // preload. Absent in the browser / server mode, so the section hides.
  desktop = (window as unknown as { hydraDesktop?: { settings?: { get(): Promise<DesktopSettings>; set(p: Partial<DesktopSettings>): Promise<DesktopSettings> } } }).hydraDesktop?.settings;
  desktopSettings = signal<DesktopSettings | null>(null);

  // Network access (HYDRA_HOST): the token to type on other devices, shown only here.
  network = signal<{ open: boolean; host: string; port: number; token?: string } | null>(null);
  showToken = signal(false);
  tokenCopied = signal(false);

  copyToken(): void {
    const t = this.network()?.token;
    if (!t) return;
    navigator.clipboard?.writeText(t).then(() => { this.tokenCopied.set(true); setTimeout(() => this.tokenCopied.set(false), 1500); }).catch(() => {});
  }

  // Global mode of the prompt-injection defense (per-agent choice counts only while this is 'ask').
  securityMode = signal<'ask' | 'trusted' | 'off'>('ask');

  setSecurityMode(mode: 'ask' | 'trusted' | 'off'): void {
    this.securityMode.set(mode);
    this.api.setSecurityMode(mode).subscribe();
  }

  // The ChatGPT plan (Sign in with ChatGPT): who is connected, the sign-in in progress and the
  // models the plan serves. Null while the key-proxy has not answered (or has no such support).
  chatgpt = signal<ChatGPTStatus | null>(null);
  chatgptBusy = signal(false);
  chatgptCopied = signal(false);
  // The address the browser was sent to, pasted when that browser is on another computer.
  chatgptAddress = signal('');
  /**
   * This page is open in a browser on another computer than the one HydraOps runs on (server
   * mode, a mini PC reached over the network). ChatGPT sends the browser back to 127.0.0.1,
   * which is then that other computer: the page does not load, and the user has to bring its
   * address back here. Said before the sign-in starts, so the error is expected, not a failure.
   */
  readonly fromAnotherComputer = !['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  chatgptAddressError = signal('');
  private chatgptPoll?: ReturnType<typeof setInterval>;

  // The connection date in the interface language (the DatePipe would use the browser's).
  formatDate(iso?: string): string {
    if (!iso) return '';
    try { return new Date(iso).toLocaleDateString(this.translate.currentLang() || undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return iso.slice(0, 10); }
  }

  loadChatGPT(): void {
    this.api.getChatGPT().subscribe({ next: s => { this.chatgpt.set(s); if (s.pending) this.watchChatGPT(); }, error: () => this.chatgpt.set(null) });
  }

  // While the browser tab is open the status is polled: the callback lands in the key-proxy, not here.
  private watchChatGPT(): void {
    if (this.chatgptPoll) return;
    this.chatgptPoll = setInterval(() => this.api.getChatGPT().subscribe({
      next: s => {
        this.chatgpt.set(s);
        if (s.pending) return;
        this.stopChatGPTWatch();
        if (s.connected) this.api.getModels().subscribe(m => this.models.set(m));
      },
      error: () => {},
    }), 2000);
  }

  private stopChatGPTWatch(): void {
    if (this.chatgptPoll) clearInterval(this.chatgptPoll);
    this.chatgptPoll = undefined;
  }

  ngOnDestroy(): void {
    this.stopChatGPTWatch();
    // A field still being typed in when the view is left (a shortcut, the back button).
    for (const key of Object.keys(this.config())) this.commit(key);
  }

  connectChatGPT(): void {
    this.chatgptBusy.set(true);
    this.api.chatgptAction('signin').subscribe({
      next: r => {
        this.chatgptBusy.set(false);
        // The system browser on the desktop (the shell routes window.open there); a tab in the browser.
        if (r.url) window.open(r.url, '_blank', 'noopener');
        this.loadChatGPT();
      },
      error: e => {
        this.chatgptBusy.set(false);
        this.chatgpt.update(s => ({ ...(s ?? { connected: false, status: 'disconnected', models: [], pending: null }), lastError: e?.error?.error || e?.message || 'unknown' }));
      },
    });
  }

  finishChatGPTFromAddress(): void {
    const url = this.chatgptAddress().trim();
    if (!url) return;
    this.chatgptBusy.set(true);
    this.chatgptAddressError.set('');
    this.api.chatgptCallback(url).subscribe({
      next: () => { this.chatgptBusy.set(false); this.chatgptAddress.set(''); this.loadChatGPT(); },
      error: (e) => {
        this.chatgptBusy.set(false);
        // The reason in the user's language when it is one of the known ones; else as the server said it.
        const key = `config.chatgpt.addressErrors.${e?.error?.code}`;
        const said = this.translate.instant(key);
        this.chatgptAddressError.set(said !== key ? said : e?.error?.error || e?.message || 'unknown');
      },
    });
  }

  cancelChatGPT(): void {
    this.api.chatgptAction('cancel').subscribe({ next: () => { this.stopChatGPTWatch(); this.loadChatGPT(); }, error: () => {} });
  }

  disconnectChatGPT(): void {
    this.chatgptBusy.set(true);
    this.api.chatgptAction('signout').subscribe({
      next: () => { this.chatgptBusy.set(false); this.loadChatGPT(); this.api.getModels().subscribe(m => this.models.set(m)); },
      error: () => this.chatgptBusy.set(false),
    });
  }

  refreshChatGPTModels(): void {
    this.chatgptBusy.set(true);
    this.api.chatgptAction('models').subscribe({
      next: () => { this.chatgptBusy.set(false); this.loadChatGPT(); this.api.getModels().subscribe(m => this.models.set(m)); },
      error: () => this.chatgptBusy.set(false),
    });
  }

  copyChatGPTLink(): void {
    const u = this.chatgpt()?.pending?.url;
    if (!u) return;
    navigator.clipboard?.writeText(u).then(() => { this.chatgptCopied.set(true); setTimeout(() => this.chatgptCopied.set(false), 1500); }).catch(() => {});
  }

  ngOnInit(): void {
    this.fetchConfig();
    // LM Studio's state is asked for on opening the view, not only after a save.
    this.lms.refresh();
    this.loadChatGPT();
    this.api.getSecurityMode().subscribe({ next: r => this.securityMode.set(r.mode), error: () => {} });
    this.api.getNetworkAccess().subscribe({ next: r => this.network.set(r), error: () => {} });
    this.desktop?.get().then(s => this.desktopSettings.set(s)).catch(() => {});
  }

  setDesktop(patch: Partial<DesktopSettings>): void {
    this.desktop?.set(patch).then(s => this.desktopSettings.set(s)).catch(() => {});
  }

  fetchConfig(): void {
    this.api.getConfig().subscribe(c => { this.config.set(c); this.stored.set({ ...c }); });
    this.api.getModels().subscribe(m => this.models.set(m));
    this.api.getCalendarSettings().subscribe({ next: s => { this.systemTz.set(s.system); this.calendarTz.set(s.timezone === s.system ? '' : s.timezone); }, error: () => {} });
    this.api.getTimezones().subscribe({ next: t => this.timezones.set(t.timezones), error: () => {} });
  }

  // The calendar's zone: saved on change, apart from the rest of the form (it lives in the
  // calendar's settings, not in the .env).
  readonly timezones = signal<string[]>([]);
  readonly calendarTz = signal('');
  readonly systemTz = signal('');
  readonly tzSaved = signal(false);
  setCalendarTz(tz: string): void {
    this.calendarTz.set(tz);
    this.api.saveCalendarSettings(tz).subscribe({
      next: s => { this.systemTz.set(s.system); this.tzSaved.set(true); setTimeout(() => this.tzSaved.set(false), 2500); },
      error: () => {},
    });
  }

  updateField(key: string, value: string): void {
    this.config.update(c => ({ ...c, [key]: value }));
  }

  private valueOf(source: object, key: string): string {
    const v = (source as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : '';
  }

  /** Whether the server has a value for this key or token (its "Remove" button shows then). */
  hasStored(key: string): boolean {
    return this.valueOf(this.stored(), key) !== '';
  }

  /** A choice (a list, a button): kept and saved at once. */
  choose(key: string, value: string): void {
    this.updateField(key, value);
    this.commit(key);
  }

  /** Saves one field if it changed. Called when a typed field is left or Enter is pressed in it. */
  commit(key: string, field?: EventTarget | null): void {
    const value = this.valueOf(this.config(), key);
    const before = this.valueOf(this.stored(), key);
    if (typeof (this.config() as Record<string, unknown>)[key] !== 'string' || value === before) return;
    // A key left empty, or its masked value edited by hand, is put back as it was.
    if (this.secrets.has(key) && (value.trim() === '' || value.includes('...............'))) {
      this.updateField(key, before);
      // Typed and left in one go, the view may not have drawn in between: put it back by hand.
      if (field instanceof HTMLInputElement) field.value = before;
      return;
    }
    this.send(key, value);
  }

  removeSecret(key: string): void {
    this.updateField(key, '');
    this.send(key, '');
  }

  private setFieldState(key: string, state: 'saving' | 'saved' | 'error' | null): void {
    this.fieldState.update(s => {
      const next = { ...s };
      if (state) next[key] = state; else delete next[key];
      return next;
    });
  }

  private send(key: string, value: string): void {
    this.setFieldState(key, 'saving');
    this.api.saveConfig({ [key]: value } as Partial<AppConfig>).subscribe({
      next: () => {
        this.stored.update(s => ({ ...s, [key]: value }));
        this.setFieldState(key, 'saved');
        setTimeout(() => { if (this.fieldState()[key] === 'saved') this.setFieldState(key, null); }, 2500);
        const local = key.startsWith('localLlm') || key.startsWith('lmstudio');
        if (this.secrets.has(key)) {
          // The server answers a stored key masked: show that, unless it was typed over meanwhile.
          this.api.getConfig().subscribe(c => {
            const masked = this.valueOf(c, key);
            this.stored.update(s => ({ ...s, [key]: masked }));
            if (this.valueOf(this.config(), key) === value) this.updateField(key, masked);
          });
        }
        if (this.secrets.has(key) || local) this.api.getModels().subscribe(m => this.models.set(m));
        if (key.startsWith('lmstudio')) this.lms.refresh();
      },
      error: () => this.setFieldState(key, 'error'),
    });
  }

  setLang(lang: string): void {
    this.translate.use(lang);
    localStorage.setItem('hydra_lang', lang);
    // En el escritorio, refleja el idioma en el menú nativo y el Acerca de.
    (window as unknown as { hydraDesktop?: { setLang?: (l: string) => void } })
      .hydraDesktop?.setLang?.(lang);
  }
}
