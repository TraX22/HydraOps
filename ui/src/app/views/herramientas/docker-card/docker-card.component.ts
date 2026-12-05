import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService, DockerContainer, InstalledService, ServiceCatalogEntry, ServicesOverview } from '../../../services/api.service';
import { FoldCardDirective } from '../../../shared/fold-card.directive';

/**
 * Herramientas → Docker. Whether this computer has Docker (or Podman) running, the services
 * of HydraOps' catalog that it can install there, the ones installed (start, stop, logs,
 * remove), and every container HydraOps made. HydraOps drives the engine itself; an agent can
 * only propose a catalog service, on a card the user approves.
 */
@Component({
  selector: 'app-docker-card',
  standalone: true,
  imports: [TranslatePipe, RouterLink, FoldCardDirective],
  templateUrl: './docker-card.component.html',
  styleUrl: './docker-card.component.css',
})
export class DockerCardComponent implements OnInit {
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
  logs = signal<{ id: string; text: string } | null>(null);
  showContainers = signal(false);

  ngOnInit(): void { this.load(); }

  load(refresh = false): void {
    this.api.getServices(refresh).subscribe({
      next: o => { this.overview.set(o); this.error.set(''); },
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

  install(s: ServiceCatalogEntry): void {
    this.confirming.set(null);
    this.working.set(s.id);
    this.error.set('');
    this.api.installService(s.id).subscribe({
      next: () => { this.working.set(null); this.load(); },
      error: e => { this.working.set(null); this.error.set(`${s.name}: ${e?.error?.detail ?? e?.message ?? 'error'}`); this.load(); },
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

  askRemove(s: InstalledService): void { this.dropData.set(false); this.removing.set(s); }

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
