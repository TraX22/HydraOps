import { RouterLink } from '@angular/router';
import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { FoldCardDirective } from '../../shared/fold-card.directive';
import { AddonCatalogComponent } from './addon-catalog/addon-catalog.component';
import {
  ApiService,
  AppConfig,
  McpConfig,
  McpStatusResponse,
  NativeAddon,
  AddonProblem,
  AddonPackage, AddonSettingStatus, AddonActionButton, AddonActionResult, ConnectionSignIn,
} from '../../services/api.service';

const STATUS_POLL_MS = 15_000;

@Component({
  selector: 'app-addons',
  standalone: true,
  imports: [FormsModule, TranslatePipe, FoldCardDirective, AddonCatalogComponent, RouterLink],
  templateUrl: './addons.component.html',
  styleUrl: './addons.component.css',
})
export class AddonsComponent implements OnInit {
  private api = inject(ApiService);
  private translate = inject(TranslateService);

  nativeAddons = signal<NativeAddon[]>([]);
  /** The user's add-ons that did not load, each with its reason. */
  addonProblems = signal<AddonProblem[]>([]);
  /** The user's add-ons, one per folder of my_addons: what each is and what it brings. */
  packages = signal<AddonPackage[]>([]);
  /** The tools HydraOps brings, without the user's own (those have their add-on's card). */
  builtinAddons = computed(() => this.nativeAddons().filter(a => a.source !== 'my_addons'));
  /** HydraOps's own tools are shown folded once the user has add-ons of their own; what they chose is remembered. */
  private builtinChoice = signal<boolean | null>(AddonsComponent.storedBuiltinChoice());
  builtinOpen = computed(() => this.builtinChoice() ?? (this.packages().length === 0 && this.addonProblems().length === 0));
  /** The add-on whose removal is being confirmed, and one being removed. */
  removing = signal<string | null>(null);
  removeBusy = signal(false);
  removeError = signal('');

  private static storedBuiltinChoice(): boolean | null {
    try { const v = localStorage.getItem('hydra_addons_builtin_open'); return v === '1' ? true : v === '0' ? false : null; } catch { return null; }
  }
  mcpConfig = signal<McpConfig>({ mcpServers: {} });
  mcpStatus = signal<McpStatusResponse | null>(null);

  // JSON editor
  editingJson = signal(false);
  jsonText = signal('');
  jsonError = signal('');
  jsonSaved = signal(false);

  // Per-addon API-key input (only addons with requiresKey). Keyed by addon name.
  // One draft per add-on; an add-on nobody typed into has no entry yet.
  keyInput = signal<Record<string, string | undefined>>({});
  keySaved = signal<Record<string, boolean>>({});

  constructor() {
    const timer = setInterval(() => this.refreshStatus(), STATUS_POLL_MS);
    inject(DestroyRef).onDestroy(() => { clearInterval(timer); for (const t of this.signInPolls.values()) clearInterval(t); });
  }

  ngOnInit(): void {
    this.loadAddons();
    this.api.getMcpConfig().subscribe(c => this.mcpConfig.set(c));
    this.refreshStatus();
  }

  refreshStatus(): void {
    this.api.getMcpStatus().subscribe(s => {
      this.mcpStatus.set(s);
      // Each connection the user signs in to says where its sign-in is; while one is in progress it is asked more often.
      for (const server of s.servers) if (server.signIn && !server.insecureSecret && this.signIn()[server.name]?.state !== 'signing_in') this.loadSignIn(server.name);
    });
  }

  // ── A connection the user signs in to with an account, in a browser ──
  readonly fromAnotherComputer = !['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  signIn = signal<Record<string, ConnectionSignIn | undefined>>({});
  signInBusy = signal<string | null>(null);
  signInAddress = signal<Record<string, string | undefined>>({});
  signInError = signal<Record<string, string | undefined>>({});
  private signInPolls = new Map<string, ReturnType<typeof setInterval>>();

  signInOf(server: string): ConnectionSignIn | null { return this.signIn()[server] ?? null; }
  /** The page of this attempt may not be opened yet: the key-proxy has not been told the user saw its hosts. */
  mustConfirmHosts(si: ConnectionSignIn): boolean { return !!si.confirmHosts && !si.confirmed; }
  goOnWithSignIn(server: string, si: ConnectionSignIn): void {
    const url = si.url;
    // Opened at once, inside the click (a browser blocks a window opened later); its answer is taken only once the confirmation below is in.
    if (url) window.open(url, '_blank', 'noopener');
    this.api.confirmConnectionSignIn(server, si.attempt ?? '').subscribe({ next: () => this.loadSignIn(server), error: e => this.signInFailed(server, e) });
  }
  /** The worker's "not signed in" outlives the sign-in by a few seconds, until it tries again: not shown once signed in. */
  signInErrorStale(server: { name: string; signIn?: boolean; error?: string }): boolean {
    return !!server.signIn && this.signIn()[server.name]?.state === 'connected' && /is not signed in/.test(server.error ?? '');
  }
  setSignInAddress(server: string, value: string): void { this.signInAddress.update(m => ({ ...m, [server]: value })); }
  private signInFailed(server: string, e: any): void {
    const key = `addons.signIn.errors.${e?.error?.error}`;
    const said = this.translate.instant(key);
    this.signInError.update(m => ({ ...m, [server]: said !== key ? said : e?.error?.message || e?.message || 'unknown' }));
  }

  private loadSignIn(server: string): void {
    this.api.getConnectionSignIn(server).subscribe({
      next: s => {
        this.signIn.update(m => ({ ...m, [server]: s }));
        const waiting = s.state === 'signing_in' || s.state === 'finishing';
        // While the browser tab is open the state is asked every two seconds: the callback lands in the key-proxy, not here.
        if (waiting && !this.signInPolls.has(server)) this.signInPolls.set(server, setInterval(() => this.loadSignIn(server), 2000));
        if (!waiting) this.stopSignInPoll(server);
      },
      error: () => {},
    });
  }
  private stopSignInPoll(server: string): void {
    const t = this.signInPolls.get(server);
    if (t) clearInterval(t);
    this.signInPolls.delete(server);
  }

  connectConnection(server: string): void {
    this.signInBusy.set(server);
    this.signInError.update(m => ({ ...m, [server]: undefined }));
    this.api.connectionSignInAction(server, 'start').subscribe({
      next: r => {
        this.signInBusy.set(null);
        // The system browser on the desktop (the shell routes window.open there); a tab in the browser.
        // When some host of the sign-in is not the connection's own, the user sees them first.
        if (r.url && !r.confirmHosts) window.open(r.url, '_blank', 'noopener');
        this.loadSignIn(server);
      },
      error: e => { this.signInBusy.set(null); this.signInFailed(server, e); },
    });
  }
  finishConnectionSignIn(server: string): void {
    const url = (this.signInAddress()[server] || '').trim();
    if (!url) return;
    this.signInError.update(m => ({ ...m, [server]: undefined }));
    this.api.connectionSignInCallback(server, url).subscribe({
      next: () => { this.setSignInAddress(server, ''); this.loadSignIn(server); },
      error: e => this.signInFailed(server, e),
    });
  }
  cancelConnectionSignIn(server: string): void {
    this.api.connectionSignInAction(server, 'cancel').subscribe({ next: () => this.loadSignIn(server), error: () => {} });
  }
  signOutConnection(server: string): void {
    this.signInBusy.set(server);
    this.api.connectionSignInAction(server, 'signout').subscribe({
      next: () => { this.signInBusy.set(null); this.loadSignIn(server); },
      error: e => { this.signInBusy.set(null); this.signInFailed(server, e); },
    });
  }

  /** The installed add-ons that have a newer version in the catalog: folder → version. */
  catalogUpdates = signal<Record<string, string>>({});

  loadAddons(): void {
    this.api.getNativeAddons().subscribe(r => { this.nativeAddons.set(r.addons); this.addonProblems.set(r.problems ?? []); this.packages.set(r.packages ?? []); });
  }

  toggleBuiltin(): void {
    const next = !this.builtinOpen();
    this.builtinChoice.set(next);
    try { localStorage.setItem('hydra_addons_builtin_open', next ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  // ── The user's add-ons ──
  /** An add-on is on when every one of its tools is. */
  packageOn(p: AddonPackage): boolean { return p.on ?? (p.tools.length > 0 && p.tools.every(t => t.enabled)); }

  /** The add-on's switch: all its tools on, or all off. */
  togglePackage(p: AddonPackage): void {
    const enabled = !this.packageOn(p);
    const names = new Set(p.tools.map(t => t.name));
    this.packages.update(list => list.map(x => (x.folder === p.folder ? { ...x, on: enabled, tools: x.tools.map(t => ({ ...t, enabled })) } : x)));
    this.nativeAddons.update(list => list.map(a => (names.has(a.name) ? { ...a, enabled } : a)));
    // One switch for all it brings: the API also switches its connection and puts or takes away its skills.
    this.api.switchAddon(p.folder, enabled).subscribe({
      next: () => { if (p.connection || p.skills?.length) { this.loadAddons(); this.refreshStatus(); } },
      error: () => this.loadAddons(),
    });
  }

  /** my_addons is being read again, and what that gave. */
  reloading = signal(false);
  reloadNote = signal<{ key: string; params?: Record<string, unknown> } | null>(null);

  /** Reads my_addons again without restarting: for an add-on copied in or edited by hand. */
  reloadOwn(catalog?: AddonCatalogComponent): void {
    if (this.reloading()) return;
    this.reloading.set(true);
    this.reloadNote.set(null);
    this.api.reloadAddons().subscribe({
      next: r => {
        this.reloading.set(false);
        this.reloadNote.set(r.reloaded.length || r.removed.length ? { key: 'addons.reloadDone', params: { n: r.reloaded.length, gone: r.removed.length } } : { key: 'addons.reloadSame' });
        this.loadAddons();
        catalog?.refreshAfterChange();
      },
      error: () => { this.reloading.set(false); this.reloadNote.set({ key: 'addons.reloadFailed' }); },
    });
  }

  /** The add-on from GitHub being asked about, and what GitHub answered for each: nothing newer, or it could not be asked. */
  checking = signal('');
  checkNote = signal<Record<string, string>>({});

  /** Asks GitHub whether the add-on's folder moved on. If it did, the update's preview opens, at the commit found. */
  checkGitHub(p: AddonPackage, catalog?: AddonCatalogComponent): void {
    if (this.checking()) return;
    this.checking.set(p.folder);
    this.checkNote.update(n => ({ ...n, [p.folder]: '' }));
    this.api.checkGitHubAddon(p.folder).subscribe({
      next: r => {
        this.checking.set('');
        if (r.updateAvailable && r.url && catalog) catalog.openGitHub(r.url, r.commit, p.manifest?.title ?? p.folder);
        else this.checkNote.update(n => ({ ...n, [p.folder]: 'addons.github.upToDate' }));
      },
      error: err => {
        this.checking.set('');
        this.checkNote.update(n => ({ ...n, [p.folder]: err?.status === 429 ? 'addons.github.errors.rate_limited' : 'addons.github.errors.github_error' }));
      },
    });
  }

  askRemove(p: AddonPackage): void { this.removeError.set(''); this.removing.set(p.folder); }
  cancelRemove(): void { if (!this.removeBusy()) this.removing.set(null); }

  confirmRemove(p: AddonPackage, catalog?: AddonCatalogComponent): void {
    if (this.removeBusy()) return;
    this.removeBusy.set(true);
    this.api.removeAddon(p.folder).subscribe({
      next: () => { this.removeBusy.set(false); this.removing.set(null); this.loadAddons(); catalog?.refreshAfterChange(); },
      error: () => { this.removeBusy.set(false); this.removeError.set('addons.removeFailed'); },
    });
  }

  // ── Native addons ──
  toggleNative(addon: NativeAddon): void {
    const updated = this.nativeAddons().map(a =>
      a.name === addon.name ? { ...a, enabled: !a.enabled } : a
    );
    this.nativeAddons.set(updated);
    const state: Record<string, boolean> = {};
    for (const a of updated) state[a.name] = a.enabled;
    this.api.saveNativeAddons(state).subscribe();
  }

  // ── An add-on's API key (e.g. brave_search) ──
  updateKeyInput(name: string, value: string): void {
    this.keyInput.update(m => ({ ...m, [name]: value }));
  }

  saveAddonKey(addon: NativeAddon): void {
    const req = addon.requiresKey;
    const value = (this.keyInput()[addon.name] || '').trim();
    if (!req || !value) return;
    // Reuse the POST /config contract: the real key goes ONLY to the keystore
    // (via PROVIDER_KEY_NAMES) and the worker receives the "proxy" placeholder.
    this.api.saveConfig({ [req.configField]: value } as Partial<AppConfig>).subscribe(() => {
      // Mark it configured and clear the input; brief feedback.
      this.nativeAddons.update(list =>
        list.map(a => (a.name === addon.name ? { ...a, keyConfigured: true } : a)),
      );
      this.keyInput.update(m => ({ ...m, [addon.name]: '' }));
      this.keySaved.update(m => ({ ...m, [addon.name]: true }));
      setTimeout(() => this.keySaved.update(m => ({ ...m, [addon.name]: false })), 2000);
    });
  }

  // ── The key of a service an add-on's code calls: saved in the key store, put in the request by HydraOps ──
  serviceField(folder: string, service: string, secret: string): string { return `addon:${folder}:${service}:${secret}`; }
  serviceUrlField(folder: string, service: string): string { return `addon-url:${folder}:${service}`; }
  /** Why the address just typed was not saved, by its field. */
  serviceUrlError = signal<Record<string, string | undefined>>({});

  private putServices(folder: string, services: AddonPackage['services']): void {
    this.packages.update(list => list.map(p => (p.folder === folder ? { ...p, services } : p)));
  }
  private flashSaved(field: string): void {
    this.keyInput.update(m => ({ ...m, [field]: '' }));
    this.keySaved.update(m => ({ ...m, [field]: true }));
    setTimeout(() => this.keySaved.update(m => ({ ...m, [field]: false })), 2000);
  }

  saveServiceSecret(folder: string, service: string, secret: string, url: string): void {
    const field = this.serviceField(folder, service, secret);
    const value = (this.keyInput()[field] || '').trim();
    if (!value) return;
    this.api.setAddonServiceSecret(folder, service, secret, value, url).subscribe({
      next: r => { this.putServices(folder, r.services); this.flashSaved(field); },
      // The service is at another address than the card showed: nothing was saved; the card is read again.
      error: () => this.loadAddons(),
    });
  }

  removeServiceSecret(folder: string, service: string, secret: string): void {
    this.api.setAddonServiceSecret(folder, service, secret, '').subscribe(r => this.putServices(folder, r.services));
  }

  /** Saves the address typed for a service the user runs themselves; `reset` goes back to the add-on's own. */
  saveServiceUrl(folder: string, service: string, reset = false): void {
    const field = this.serviceUrlField(folder, service);
    const value = reset ? '' : (this.keyInput()[field] || '').trim();
    if (!reset && !value) return;
    this.serviceUrlError.update(m => ({ ...m, [field]: undefined }));
    this.api.setAddonServiceUrl(folder, service, value).subscribe({
      next: r => { this.putServices(folder, r.services); this.flashSaved(field); },
      error: e => this.serviceUrlError.update(m => ({ ...m, [field]: e?.error?.error === 'insecure_url' ? 'addons.serviceUrlInsecure' : 'addons.serviceUrlBad' })),
    });
  }

  // ── An add-on's settings form: the values typed and not saved yet, by add-on and setting ──
  settingsDraft = signal<Record<string, Record<string, unknown>>>({});
  /** Why a value was not saved, by add-on and setting (the API's words), or a general failure under "". */
  settingsErrors = signal<Record<string, Record<string, string>>>({});

  settingShown(p: AddonPackage, s: AddonSettingStatus): unknown {
    const d = this.settingsDraft()[p.folder];
    return d && Object.prototype.hasOwnProperty.call(d, s.name) ? d[s.name] : s.value;
  }
  setSetting(folder: string, name: string, value: unknown): void {
    this.settingsDraft.update(m => ({ ...m, [folder]: { ...(m[folder] ?? {}), [name]: value } }));
  }
  settingsChanged(folder: string): boolean { return Object.keys(this.settingsDraft()[folder] ?? {}).length > 0; }
  settingLabel(p: AddonPackage, name: string): string { return p.settings?.find(s => s.name === name)?.label || name; }
  missingLabels(p: AddonPackage): string { return (p.settingsMissing ?? []).map(n => this.settingLabel(p, n)).join(', '); }

  saveSettings(p: AddonPackage): void {
    const values = this.settingsDraft()[p.folder];
    if (!values) return;
    this.settingsErrors.update(m => ({ ...m, [p.folder]: {} }));
    this.api.setAddonSettings(p.folder, values).subscribe({
      next: r => {
        this.packages.update(list => list.map(x => (x.folder === p.folder ? { ...x, settings: r.settings, settingsMissing: r.settingsMissing } : x)));
        this.settingsDraft.update(m => { const n = { ...m }; delete n[p.folder]; return n; });
        this.keySaved.update(m => ({ ...m, ['settings:' + p.folder]: true }));
        setTimeout(() => this.keySaved.update(m => ({ ...m, ['settings:' + p.folder]: false })), 2000);
      },
      error: e => this.settingsErrors.update(m => ({ ...m, [p.folder]: e?.error?.problems ?? { '': 'addons.settingsFailed' } })),
    });
  }

  // ── An add-on's buttons: each runs one of its tools, here, with the arguments its addon.json gives ──
  /** The button waiting for "are you sure?", as folder:action. */
  confirmingAction = signal<string | null>(null);
  /** The button running now, as folder:action. */
  runningAction = signal<string | null>(null);
  /** What the last button of each add-on returned, or why it did not run. */
  actionResults = signal<Record<string, (AddonActionResult & { label: string }) | { label: string; error: string; detail?: string }>>({});

  /** A tool that acts, or one the add-on says to confirm, asks first. */
  private asksFirst(a: AddonActionButton): boolean { return !!a.confirm || a.class === 'acts' || a.class === 'both' || a.class === 'approve'; }

  pressAction(p: AddonPackage, a: AddonActionButton): void {
    if (this.runningAction()) return;
    if (this.asksFirst(a) && this.confirmingAction() !== `${p.folder}:${a.name}`) { this.confirmingAction.set(`${p.folder}:${a.name}`); return; }
    this.runAction(p, a);
  }

  runAction(p: AddonPackage, a: AddonActionButton): void {
    this.confirmingAction.set(null);
    this.runningAction.set(`${p.folder}:${a.name}`);
    this.api.runAddonAction(p.folder, a.name).subscribe({
      next: r => { this.runningAction.set(null); this.actionResults.update(m => ({ ...m, [p.folder]: { ...r, label: a.label } })); },
      error: e => {
        this.runningAction.set(null);
        const code = e?.error?.error;
        const key = code === 'switched_off' ? 'addons.actionOff' : code === 'tool_off' ? 'addons.actionToolOff' : code === 'busy' ? 'addons.actionBusy' : code === 'bad_args' ? 'addons.actionBadArgs' : 'addons.actionFailed';
        this.actionResults.update(m => ({ ...m, [p.folder]: { label: a.label, error: key, ...(e?.error?.detail ? { detail: String(e.error.detail) } : {}) } }));
      },
    });
  }

  confirmingFor(p: AddonPackage): AddonActionButton | null {
    const c = this.confirmingAction();
    return c?.startsWith(p.folder + ':') ? p.actions?.find(a => `${p.folder}:${a.name}` === c) ?? null : null;
  }
  actionResultOf(p: AddonPackage): any { return this.actionResults()[p.folder] ?? null; }
  closeActionResult(folder: string): void { this.actionResults.update(m => { const n = { ...m }; delete n[folder]; return n; }); }
  fileUrl(path: string): string { return this.api.storageUrl(path); }

  // ── A connection's key: saved in the key store, never in the connection's entry ──
  secretField(server: string, secret: string): string { return `mcp:${server}:${secret}`; }

  saveConnectionSecret(server: string, secret: string): void {
    const field = this.secretField(server, secret);
    const value = (this.keyInput()[field] || '').trim();
    if (!value) return;
    this.api.setConnectionSecret(server, secret, value).subscribe(r => {
      this.mcpStatus.update(st => st && { ...st, servers: st.servers.map(s => (s.name === server ? { ...s, secrets: r.secrets } : s)) });
      this.keyInput.update(m => ({ ...m, [field]: '' }));
      this.keySaved.update(m => ({ ...m, [field]: true }));
      setTimeout(() => this.keySaved.update(m => ({ ...m, [field]: false })), 2000);
    });
  }

  removeConnectionSecret(server: string, secret: string): void {
    this.api.setConnectionSecret(server, secret, '').subscribe(r => {
      this.mcpStatus.update(st => st && { ...st, servers: st.servers.map(s => (s.name === server ? { ...s, secrets: r.secrets } : s)) });
    });
  }

  // ── MCP servers ──
  toggleServer(name: string): void {
    const cfg = this.mcpConfig();
    const next = cfg.mcpServers[name]?.switch === 'on' ? 'off' as const : 'on' as const;
    const updated: McpConfig = {
      mcpServers: { ...cfg.mcpServers, [name]: { ...cfg.mcpServers[name], switch: next } },
    };
    this.mcpConfig.set(updated);
    this.api.saveMcpConfig(updated).subscribe(() => this.refreshStatus());
  }

  stateColor(state: string): string {
    switch (state) {
      case 'connected': return 'var(--status-online)';
      case 'connecting': return 'var(--status-working)';
      case 'failed':
      case 'timeout': return '#ef4444';
      case 'unknown': return '#f59e0b';
      default: return 'var(--text-muted)'; // off / disconnected
    }
  }

  // ── JSON editor ──
  openJsonEditor(): void {
    this.jsonText.set(JSON.stringify(this.mcpConfig(), null, 2));
    this.jsonError.set('');
    this.editingJson.set(true);
  }

  cancelJson(): void {
    this.editingJson.set(false);
    this.jsonError.set('');
  }

  saveJson(): void {
    this.jsonError.set('');
    let parsed: McpConfig;
    try {
      parsed = JSON.parse(this.jsonText());
    } catch {
      this.jsonError.set('invalid');
      return;
    }
    if (!parsed || typeof parsed.mcpServers !== 'object' || parsed.mcpServers === null) {
      this.jsonError.set('structure');
      return;
    }
    this.api.saveMcpConfig(parsed).subscribe(() => {
      this.mcpConfig.set(parsed);
      this.editingJson.set(false);
      this.jsonSaved.set(true);
      setTimeout(() => this.jsonSaved.set(false), 2000);
      this.refreshStatus();
    });
  }
}
