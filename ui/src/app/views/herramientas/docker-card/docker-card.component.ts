import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService, DockerContainer, InstalledService, MyServiceRecipe, ServiceCatalogEntry, ServicesOverview, ServiceInstallResult, ServiceUpdatePreview } from '../../../services/api.service';
import { FoldCardDirective } from '../../../shared/fold-card.directive';

/**
 * Herramientas → Docker. Whether this computer has Docker (or Podman) running, the services
 * of HydraOps' catalog that it can install there, the ones installed (start, stop, logs,
 * remove), and every container HydraOps made. HydraOps drives the engine itself; an agent can
 * only propose a catalog service, on a card the user approves. "My services" holds recipes the
 * user writes: the same format and the same container, not reviewed by anyone at HydraOps.
 */
@Component({
  selector: 'app-docker-card',
  standalone: true,
  imports: [TranslatePipe, RouterLink, FoldCardDirective],
  templateUrl: './docker-card.component.html',
  styleUrl: './docker-card.component.css',
})
export class DockerCardComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private translate = inject(TranslateService);

  overview = signal<ServicesOverview | null>(null);
  containers = signal<DockerContainer[]>([]);
  error = signal('');
  /** The service being worked on (install, start, stop, remove), so its buttons wait. */
  working = signal<string | null>(null);
  /** The catalog service whose install the user is confirming. */
  confirming = signal<ServiceCatalogEntry | null>(null);
  /** The installed service whose removal the user is confirming, and whether its data goes too. */
  removing = signal<InstalledService | null>(null);
  dropData = signal(false);
  /** The installed service whose update the user is confirming: what changes, read from the server. */
  updating = signal<ServiceUpdatePreview | null>(null);
  logs = signal<{ id: string; text: string } | null>(null);
  /** The generated secrets of the service whose Keys box is open; `shown` holds the names whose value is in clear. */
  secrets = signal<{ id: string; list: { name: string; value: string }[]; shown: string[]; copied: string } | null>(null);
  showContainers = signal(false);
  /** The recipe being written or edited ("My services"): its text, or null when the editor is closed. */
  draft = signal<string | null>(null);
  draftError = signal('');
  saving = signal(false);
  /** The recipe of the user's whose install, or whose deletion, is being confirmed. */
  confirmingMine = signal<MyServiceRecipe | null>(null);
  deletingMine = signal<MyServiceRecipe | null>(null);
  readonly example = '{\n  "id": "my-service",\n  "name": "My service",\n  "image": "owner/image:1.0",\n  "port": 8080,\n  "internet": "none"\n}';

  ngOnInit(): void { this.load(); }
  ngOnDestroy(): void { clearTimeout(this.again); }

  /** While the app says an install is running, the list is read again: the view may have been opened in the middle of one. */
  private again: ReturnType<typeof setTimeout> | undefined;
  /** Whether that service is being installed, from this view or from anywhere else. */
  isInstalling(id: string): boolean { return this.working() === id || !!this.overview()?.installing?.some(i => i.id === id); }
  /** Installs that have no row of their own here: a recipe an agent wrote, which is kept only once it runs. */
  otherInstalls(): { id: string; name: string }[] {
    const o = this.overview();
    const rows = new Set([...(o?.catalog ?? []).map(c => c.id), ...(o?.mine ?? []).map(r => r.id)]);
    return (o?.installing ?? []).filter(i => !rows.has(i.id));
  }
  anyInstalling(): boolean { return !!this.working() || !!this.overview()?.installing?.length; }

  load(refresh = false): void {
    this.api.getServices(refresh).subscribe({
      next: o => {
        this.overview.set(o); this.error.set('');
        clearTimeout(this.again);
        if (o.installing?.length) this.again = setTimeout(() => this.load(), 4000);
      },
      error: e => this.error.set(e?.error?.detail ?? e?.message ?? 'error'),
    });
    this.api.getDocker().subscribe({ next: d => this.containers.set(d.containers), error: () => {} });
  }

  /** Catalog services not installed yet. */
  offer(): ServiceCatalogEntry[] {
    const o = this.overview();
    if (!o) return [];
    const have = new Set(o.installed.map(s => s.id));
    return o.catalog.filter(s => !have.has(s.id));
  }

  /** Something the user should know about an install that worked. `load` does not clear it. */
  warning = signal('');

  install(s: ServiceCatalogEntry): void {
    this.confirming.set(null);
    this.working.set(s.id);
    this.error.set('');
    this.api.installService(s.id).subscribe({
      next: res => { this.working.set(null); this.connectionProblem(s.name, res); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  /** The user's recipes that are not installed. */
  mine(): MyServiceRecipe[] {
    const o = this.overview();
    if (!o) return [];
    const have = new Set(o.installed.map(s => s.id));
    return (o.mine ?? []).filter(r => !have.has(r.id));
  }

  /** The recipe an installed service came from, when it is one kept with the user's own (theirs, or one an agent wrote). */
  recipeOf(s: InstalledService): MyServiceRecipe | null {
    return s.origin === 'user' || s.origin === 'agent' ? (this.overview()?.mine ?? []).find(r => r.id === s.id) ?? null : null;
  }

  /**
   * Who wrote the recipe of an installed service, for the mark on its row: an agent's name,
   * or none for the user's own. Null for a service of the catalog, which gets no mark.
   */
  recipeAuthor(s: InstalledService): { agent: string } | null {
    if (s.origin !== 'user' && s.origin !== 'agent') return null;
    const by = this.recipeOf(s)?.by ?? (s.origin === 'agent' ? s.by : '');
    return { agent: by?.startsWith('agent:') ? by.slice(6) : '' };
  }

  editRecipe(r?: MyServiceRecipe): void {
    this.draftError.set('');
    this.draft.set(r ? JSON.stringify(r.recipe, null, 2) : '');
    // The box is under "My services", which may be below the row whose button opened it.
    setTimeout(() => document.querySelector('textarea.recipe-input')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  saveRecipe(): void {
    const text = (this.draft() ?? '').trim();
    if (!text) return;
    this.saving.set(true);
    this.draftError.set('');
    this.api.saveMyRecipe(text).subscribe({
      next: () => { this.saving.set(false); this.draft.set(null); this.load(); },
      error: e => {
        this.saving.set(false);
        const detail = e?.error?.detail ?? e?.message ?? 'error';
        this.draftError.set(e?.error?.error === 'needs_newer' ? this.translate.instant('herramientas.docker.mine.needsNewer', { detail }) : detail);
      },
    });
  }

  /** The service runs, and the connection its recipe offers was not added: said, with the reason. */
  private connectionProblem(name: string, r: ServiceInstallResult): void {
    const problem = r?.connection?.problem;
    this.warning.set(problem ? this.translate.instant(problem === 'name_taken' ? 'herramientas.docker.connectionTaken' : 'herramientas.docker.connectionFailed', { name }) : '');
  }

  installMine(r: MyServiceRecipe): void {
    this.confirmingMine.set(null);
    this.working.set(r.id);
    this.error.set('');
    this.api.installMyRecipe(r.id).subscribe({
      next: res => { this.working.set(null); this.connectionProblem(r.name ?? r.id, res); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${r.name ?? r.id}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  deleteMine(): void {
    const r = this.deletingMine();
    if (!r) return;
    this.deletingMine.set(null);
    this.api.deleteMyRecipe(r.id).subscribe({
      next: () => this.load(),
      error: e => { this.error.set(`${r.name ?? r.id}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  act(s: InstalledService, action: 'start' | 'stop'): void {
    this.working.set(s.id);
    this.api.serviceAction(s.id, action).subscribe({
      next: () => { this.working.set(null); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  toggleLogs(s: InstalledService): void {
    if (this.logs()?.id === s.id) { this.logs.set(null); return; }
    this.api.getServiceLogs(s.id).subscribe({
      next: r => this.logs.set({ id: s.id, text: r.logs || this.translate.instant('herramientas.docker.noLogs') }),
      error: e => this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`),
    });
  }

  toggleSecrets(s: InstalledService): void {
    if (this.secrets()?.id === s.id) { this.secrets.set(null); return; }
    this.api.getServiceSecrets(s.id).subscribe({
      next: r => this.secrets.set({ id: s.id, list: Object.entries(r.secrets ?? {}).map(([name, value]) => ({ name, value })), shown: [], copied: '' }),
      error: e => this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`),
    });
  }
  showSecret(name: string): void {
    const s = this.secrets(); if (!s) return;
    this.secrets.set({ ...s, shown: s.shown.includes(name) ? s.shown.filter(n => n !== name) : [...s.shown, name] });
  }
  copySecret(k: { name: string; value: string }): void {
    const s = this.secrets(); if (!s) return;
    navigator.clipboard?.writeText(k.value).then(() => this.secrets.update(v => v ? { ...v, copied: k.name } : v), () => this.showSecret(k.name));
  }

  askRemove(s: InstalledService): void { this.dropData.set(false); this.removing.set(s); }

  /** Asks what the newer recipe changes before anything is touched. */
  askUpdate(s: InstalledService): void {
    this.error.set('');
    this.api.getServiceUpdate(s.id).subscribe({
      next: p => this.updating.set(p),
      error: e => { this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }
  /** What the newer recipe asks for beyond the installed one, one line each. */
  updateAsks(p: ServiceUpdatePreview): string[] {
    const t = (k: string, params?: object) => this.translate.instant(`herramientas.docker.update.more.${k}`, params);
    const m = p.more, out: string[] = [];
    if (m.web) out.push(t('web'));
    if (m.gpu) out.push(t('gpu'));
    if (m.runsAsRoot) out.push(t('root'));
    if (m.writableRoot) out.push(t('writableRoot'));
    if (m.caps?.length) out.push(t('caps', { list: m.caps.join(', ') }));
    if (m.volumes?.length) out.push(t('volumes', { list: m.volumes.join(', ') }));
    if (m.memoryMB) out.push(t('memory', { mb: m.memoryMB }));
    if (m.connection) out.push(t('connection'));
    return out;
  }
  update(): void {
    const p = this.updating();
    if (!p) return;
    this.updating.set(null);
    this.working.set(p.id);
    this.api.updateService(p.id).subscribe({
      next: () => { this.working.set(null); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${p.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  remove(): void {
    const s = this.removing();
    if (!s) return;
    this.removing.set(null);
    this.working.set(s.id);
    this.api.uninstallService(s.id, this.dropData()).subscribe({
      next: () => { this.working.set(null); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
    });
  }

  /** Who installed it, for its row: the user, or the agent whose proposal the user approved. */
  /** Docker's state in the user's language; a state not listed is shown as Docker names it. */
  stateLabel(state: string): string {
    return ['running', 'exited', 'created', 'restarting', 'paused'].includes(state) ? this.translate.instant(`herramientas.docker.state.${state}`) : state;
  }

  installedBy(s: InstalledService): string {
    return s.by.startsWith('agent:') ? this.translate.instant('herramientas.docker.byAgent', { agent: s.by.slice(6) }) : this.translate.instant('herramientas.docker.byUser');
  }
}
