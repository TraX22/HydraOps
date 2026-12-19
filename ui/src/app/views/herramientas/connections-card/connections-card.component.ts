import { Component, computed, ElementRef, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { IconComponent } from '../../../components/icon/icon.component';
import { ApiService, CatalogConnection, ConnectionPreview, ConnectionServer, McpToolClass } from '../../../services/api.service';
import { FoldCardDirective } from '../../../shared/fold-card.directive';

// One row of the "Available" table: a catalog connection and what installing it would do.
interface AvailableRow {
  preset: CatalogConnection;
  /** install · installed · update · modified (installed, then edited by hand) · taken (a server of the user's has that name) */
  state: 'install' | 'installed' | 'update' | 'modified' | 'taken';
}

interface PreviewState {
  name: string;
  title: string;
  version: string;
  loading: boolean;
  error?: string;
  data?: ConnectionPreview;
}

/**
 * Herramientas → Connections. MCP servers ready to use, from the catalog (the presets of
 * the HydraOps-Skills repository): what each one needs on this computer, what each of
 * its tools does, install / update / remove. The servers the user configured by hand in
 * Add-ons are listed with their state, and left alone.
 */
@Component({
  selector: 'app-connections-card',
  standalone: true,
  imports: [TranslatePipe, IconComponent, FoldCardDirective],
  templateUrl: './connections-card.component.html',
  // The card vocabulary (tables, chips, buttons, drawer) is the Skills card's.
  styleUrls: ['../skills-card/skills-card.component.css', './connections-card.component.css'],
})
export class ConnectionsCardComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private translate = inject(TranslateService);
  private host: ElementRef<HTMLElement> = inject(ElementRef);

  servers = signal<ConnectionServer[]>([]);
  catalog = signal<CatalogConnection[]>([]);
  catalogError = signal(false);
  catalogLoading = signal(false);
  filter = signal('');
  busy = signal<string | null>(null);
  /** A list longer than this (tools a skill uses, agents on a connection) leaves the row's chips for a strip under the row. */
  readonly stripFrom = 3;
  error = signal('');
  notice = signal<{ kind: 'ok' | 'warn'; text: string } | null>(null);
  preview = signal<PreviewState | null>(null);
  private timers: ReturnType<typeof setTimeout>[] = [];

  private norm = (v: string) => v.replace(/\s+/g, '_').toLowerCase();

  available = computed<AvailableRow[]>(() => {
    const servers = this.servers();
    const q = this.filter().trim().toLowerCase();
    return this.catalog()
      .filter(p => !q || [p.name, p.title, p.description].some(v => v.toLowerCase().includes(q)))
      .map(preset => {
        const mine = servers.find(s => s.preset?.name === preset.name);
        let state: AvailableRow['state'] = 'install';
        if (mine) state = mine.preset!.modified ? 'modified' : mine.preset!.version === preset.version ? 'installed' : 'update';
        else if (servers.some(s => !s.preset && this.norm(s.name) === this.norm(preset.title))) state = 'taken';
        return { preset, state };
      });
  });

  private catalogVersion = computed(() => new Map(this.catalog().map(p => [p.name, p.version])));

  ngOnInit(): void {
    this.reload();
    this.loadCatalog(false);
  }

  ngOnDestroy(): void {
    this.timers.forEach(clearTimeout);
  }

  reload(): void {
    this.api.getConnections().subscribe({
      next: r => this.servers.set(r.servers),
      error: () => this.error.set(this.translate.instant('herramientas.connections.loadError')),
    });
  }

  loadCatalog(refresh: boolean): void {
    this.catalogLoading.set(true);
    this.api.getConnectionsCatalog(refresh).subscribe({
      next: r => { this.catalog.set(r.presets); this.catalogError.set(false); this.catalogLoading.set(false); },
      error: () => { this.catalogError.set(true); this.catalogLoading.set(false); },
    });
  }

  newerVersion(s: ConnectionServer): string | null {
    if (!s.preset) return null;
    const v = this.catalogVersion().get(s.preset.name);
    return v && v !== s.preset.version ? v : null;
  }

  /** The state column: a dot and what it means in plain words. */
  stateKind(s: ConnectionServer): 'ok' | 'wait' | 'off' | 'unknown' {
    if (s.state === 'connected') return 'ok';
    if (s.state === 'off') return 'off';
    if (s.state === 'connecting' || s.state === 'failed' || s.state === 'timeout') return 'wait';
    return 'unknown';
  }

  stateText(s: ConnectionServer): string {
    const t = (k: string, p?: object) => this.translate.instant('herramientas.connections.state.' + k, p);
    // Connected with nothing to offer: the program it drives is not open (Unity's editor, say). Retried by itself.
    if (s.state === 'connected') return t(s.toolCount === 0 ? 'connectedNone' : s.toolCount === 1 ? 'connectedOne' : 'connected', { n: s.toolCount });
    if (s.state === 'off') return t('off');
    if (s.state === 'connecting') return t('connecting');
    if (s.state === 'failed' || s.state === 'timeout') return t('waiting');
    // No worker reports it: nobody was given it yet, or the app has just started.
    return t(s.agents.length ? 'starting' : 'unused');
  }

  // ── Actions ──

  install(name: string, opts: { replace?: boolean } = {}): void {
    if (this.busy()) return;
    this.busy.set(name);
    this.error.set('');
    this.notice.set(null);
    this.api.installConnection(name, !!opts.replace).subscribe({
      next: r => {
        this.busy.set(null);
        this.preview.set(null);
        this.notice.set(r.launcherFound === false
          ? { kind: 'warn', text: this.translate.instant('herramientas.connections.installedMissing', { name: r.server }) }
          : { kind: 'ok', text: this.translate.instant('herramientas.connections.installedOk', { name: r.server }) });
        this.reload();
        // The workers pick the change up on their heartbeat and connect: look again a few times.
        for (const ms of [6000, 15000, 30000]) this.timers.push(setTimeout(() => this.reload(), ms));
      },
      error: err => {
        this.busy.set(null);
        this.error.set(this.failureText(err, 'herramientas.connections.installError'));
        // The button may be far from where the message is written: bring the message to the screen.
        this.timers.push(setTimeout(() => this.host.nativeElement.querySelector('[data-conn="error"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 0));
      },
    });
  }

  /** Why the catalog's entry could not be read or installed, in words; `fallback` when the app gave no reason. */
  private failureText(err: any, fallback: string): string {
    const code = err?.error?.error;
    if (code === 'invalid_preset') return this.translate.instant('herramientas.connections.invalidPreset', { detail: String(err?.error?.detail ?? '') });
    return this.translate.instant(code === 'name_taken' ? 'herramientas.connections.takenWarn' : code === 'modified' ? 'herramientas.connections.modifiedWarn' : fallback);
  }

  /** Install / update / replace from the preview, asking first when it overwrites something of the user's. */
  confirmFromPreview(p: PreviewState): void {
    const c = p.data?.conflict;
    if (c === 'manual' && !confirm(this.translate.instant('herramientas.connections.replaceConfirm', { name: p.title }))) return;
    if (c === 'modified' && !confirm(this.translate.instant('herramientas.connections.modifiedConfirm', { name: p.title }))) return;
    this.install(p.name, { replace: c === 'manual' || c === 'modified' });
  }

  /** A worker runs this connection (it reports a state), so there is a server to restart. */
  canReconnect(s: ConnectionServer): boolean {
    return s.switch === 'on' && s.state !== 'off' && s.state !== 'unknown';
  }

  reconnect(s: ConnectionServer): void {
    if (this.busy()) return;
    this.busy.set(s.name);
    this.error.set('');
    this.notice.set(null);
    this.api.reconnectConnection(s.name).subscribe({
      next: () => {
        this.busy.set(null);
        this.notice.set({ kind: 'ok', text: this.translate.instant('herramientas.connections.reconnecting', { name: s.name }) });
        // The worker acts on its next heartbeat (20 s at most), then connects: look again a few times.
        for (const ms of [6000, 15000, 30000, 60000]) this.timers.push(setTimeout(() => this.reload(), ms));
      },
      error: () => { this.busy.set(null); this.error.set(this.translate.instant('herramientas.connections.reconnectError', { name: s.name })); },
    });
  }

  remove(s: ConnectionServer): void {
    if (this.busy() || !s.preset) return;
    if (!confirm(this.translate.instant('herramientas.connections.removeConfirm', { name: s.name }))) return;
    this.busy.set(s.name);
    this.api.removeConnection(s.name).subscribe({
      next: () => { this.busy.set(null); this.reload(); },
      error: () => { this.busy.set(null); this.error.set(this.translate.instant('herramientas.connections.removeError', { name: s.name })); },
    });
  }

  // ── Preview ──

  open(name: string, title: string, version: string): void {
    this.preview.set({ name, title, version, loading: true });
    this.envDraft.set({});
    this.envNotice.set(null);
    this.api.previewConnection(name).subscribe({
      next: data => { this.envDraft.set({ ...(data.installed?.env ?? {}) }); this.patchPreview({ loading: false, data, version: data.preset.version }); },
      error: err => this.patchPreview({ loading: false, error: this.failureText(err, 'herramientas.connections.catalogError') }),
    });
  }

  private patchPreview(part: Partial<PreviewState>): void {
    const p = this.preview();
    if (p) this.preview.set({ ...p, ...part });
  }

  closePreview(): void { this.preview.set(null); }

  tools(p: PreviewState): { name: string; cls: McpToolClass }[] {
    const risk = p.data?.preset.toolRisk ?? {};
    const order: McpToolClass[] = ['neutral', 'read', 'acts', 'both', 'approve'];
    return Object.entries(risk).map(([name, cls]) => ({ name, cls })).sort((a, b) => order.indexOf(a.cls) - order.indexOf(b.cls) || a.name.localeCompare(b.name));
  }

  classesUsed(p: PreviewState): McpToolClass[] {
    const used = new Set(Object.values(p.data?.preset.toolRisk ?? {}));
    return (['neutral', 'read', 'acts', 'both', 'approve'] as McpToolClass[]).filter(c => used.has(c));
  }

  /** The environment variables the connection ships, with their values (an empty one is for the user to fill in). */
  envEntries(p: PreviewState): { key: string; value: string }[] {
    return Object.entries(p.data?.preset.server?.env ?? {}).map(([key, value]) => ({ key, value }));
  }

  // ── Variables of an installed connection, edited in the preview ──

  /** The values as the user is typing them; starts as the installed values. */
  envDraft = signal<Record<string, string>>({});
  envNotice = signal<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  /** The installed connection's variables, in the preset's order, with the draft value of each. */
  installedEnv(p: PreviewState): { key: string; value: string }[] {
    const env = p.data?.installed?.env ?? {};
    const draft = this.envDraft();
    return Object.keys(env).map(key => ({ key, value: draft[key] ?? env[key] }));
  }

  setEnvDraft(key: string, value: string): void {
    this.envDraft.update(d => ({ ...d, [key]: value }));
    this.envNotice.set(null);
  }

  /** Something typed differs from what is saved. */
  envDirty(p: PreviewState): boolean {
    const env = p.data?.installed?.env ?? {};
    const draft = this.envDraft();
    return Object.keys(env).some(k => (draft[k] ?? env[k]).trim() !== env[k]);
  }

  saveEnv(p: PreviewState): void {
    const installed = p.data?.installed;
    if (!installed || this.busy()) return;
    this.busy.set(installed.server);
    this.envNotice.set(null);
    this.api.setConnectionEnv(installed.server, this.envDraft()).subscribe({
      next: r => {
        this.busy.set(null);
        this.envDraft.set({ ...r.env });
        if (p.data) this.patchPreview({ data: { ...p.data, installed: { ...installed, env: r.env, cwd: r.cwd } } });
        this.envNotice.set({ kind: 'ok', text: this.translate.instant('herramientas.connections.envSaved') });
        // The worker restarts the server with the new values on its heartbeat: look again a few times.
        for (const ms of [6000, 15000, 30000]) this.timers.push(setTimeout(() => this.reload(), ms));
      },
      error: () => { this.busy.set(null); this.envNotice.set({ kind: 'bad', text: this.translate.instant('herramientas.connections.envSaveError') }); },
    });
  }

  /** What the preview's main button does, or null when there is nothing to do. */
  actionLabel(p: PreviewState): string | null {
    switch (p.data?.conflict) {
      case 'none': return 'herramientas.connections.install';
      case 'update': return 'herramientas.connections.update';
      case 'manual': return 'herramientas.connections.replace';
      case 'modified': return 'herramientas.connections.update';
      default: return null;
    }
  }
}
