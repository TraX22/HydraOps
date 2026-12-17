import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Observable, Subscription } from 'rxjs';
import { IconComponent } from '../../../components/icon/icon.component';
import { ApiService, Agent, DriveAccount, DriveIntegration, DriveLevel, DRIVE_LEVELS } from '../../../services/api.service';
import { FoldCardDirective } from '../../../shared/fold-card.directive';

const POLL_MS = 3000;

/**
 * Herramientas → Google Drive. The user's Drive accounts: how far each one reaches (the files
 * HydraOps creates, the whole Drive to read, the whole Drive) is chosen before the sign-in,
 * because it is what Google is asked for, and changed with another one. The OAuth client is
 * the one the Gmail card uses: here it is only typed when there is none yet.
 */
@Component({
  selector: 'app-drive-card',
  standalone: true,
  imports: [TranslatePipe, RouterLink, IconComponent, FoldCardDirective],
  templateUrl: './drive-card.component.html',
  // The card vocabulary (fields, chips, connect box, account rows) is the X card's.
  styleUrls: ['../x-card/x-card.component.css', './drive-card.component.css'],
})
export class DriveCardComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private translate = inject(TranslateService);

  d = signal<DriveIntegration | null>(null);
  agents = signal<Agent[]>([]);
  error = signal('');
  busy = signal(false);
  saved = signal(false);

  clientId = signal('');
  clientSecret = signal('');

  readonly levels = DRIVE_LEVELS;
  /** The level picker is open: for a new account, or for `reconnecting`. */
  choosing = signal(false);
  level = signal<DriveLevel>('own');
  reconnecting = signal<DriveAccount | null>(null);
  link = signal<{ url: string; level: DriveLevel } | null>(null);
  pasteUrl = signal('');
  copied = signal(false);
  /** What is being done with gwscli, and whether Google has a newer one (null: not asked yet). */
  working = signal<'install' | 'check' | 'remove' | null>(null);
  newer = signal<boolean | null>(null);
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private clientSaved?: Subscription;

  /** Agents not yet allowed on a given account, for its "+ agent" picker. */
  pickable = computed(() => {
    const all = this.agents();
    return (account: DriveAccount) => all.filter(a => !account.agents.includes(a.id));
  });

  ngOnInit(): void {
    this.reload();
    this.clientSaved = this.api.googleClientSaved.subscribe(() => this.reload());
    this.api.getAgents().subscribe({ next: a => this.agents.set(a), error: () => {} });
  }
  ngOnDestroy(): void { this.stopPolling(); this.clientSaved?.unsubscribe(); }

  private reload(): void {
    this.api.getDriveIntegration().subscribe({ next: d => this.apply(d), error: e => this.error.set(this.errorText(e)) });
  }

  private apply(d: DriveIntegration): void {
    this.d.set(d);
    if (d.pending) {
      if (this.link()?.url !== d.pending.url) this.link.set({ url: d.pending.url, level: d.pending.level });
      this.startPolling();
    } else {
      // The sign-in ended (an account came in, or it expired): the link is no longer valid.
      if (this.link()) { this.link.set(null); this.pasteUrl.set(''); this.reconnecting.set(null); }
      this.stopPolling();
      if (d.lastError) this.error.set(d.lastError);
    }
  }

  /** One request that answers with the card's status. */
  private run(request: Observable<DriveIntegration>, done?: () => void): void {
    this.busy.set(true);
    this.error.set('');
    request.subscribe({
      next: d => { this.busy.set(false); done?.(); this.apply(d); },
      error: e => { this.busy.set(false); this.error.set(this.errorText(e)); },
    });
  }

  saveApp(): void {
    const id = this.clientId().trim(), secret = this.clientSecret().trim();
    if (this.busy() || !id || !secret) return;
    this.run(this.api.saveDriveApp(id, secret), () => { this.clientId.set(''); this.clientSecret.set(''); this.flash(); });
  }

  // ── Connecting accounts ──

  connect(account: DriveAccount | null = null): void {
    if (this.busy() || this.link()) return;
    this.error.set('');
    this.reconnecting.set(account);
    this.level.set(account?.level ?? 'own');
    this.choosing.set(true);
  }

  startConnect(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.api.connectDriveAccount(this.level(), this.reconnecting()?.id).subscribe({
      next: l => { this.busy.set(false); this.choosing.set(false); this.link.set(l); this.copied.set(false); this.startPolling(); },
      error: e => { this.busy.set(false); this.error.set(this.errorText(e)); },
    });
  }

  cancel(): void {
    this.choosing.set(false);
    this.reconnecting.set(null);
    if (this.link()) this.run(this.api.cancelDriveConnect(), () => { this.link.set(null); this.pasteUrl.set(''); });
  }

  copyLink(): void {
    const l = this.link();
    if (!l) return;
    navigator.clipboard?.writeText(l.url).then(() => { this.copied.set(true); setTimeout(() => this.copied.set(false), 2000); }).catch(() => {});
  }

  /** The address Google sent the browser to, pasted by hand (server mode). */
  finishByHand(): void {
    const url = this.pasteUrl().trim();
    if (!url || this.busy()) return;
    this.run(this.api.finishDriveConnect(url), () => { this.link.set(null); this.pasteUrl.set(''); this.reconnecting.set(null); this.flash(); });
  }

  private startPolling(): void {
    this.pollTimer ??= setInterval(() => this.api.getDriveIntegration().subscribe({ next: d => this.apply(d), error: () => {} }), POLL_MS);
  }
  private stopPolling(): void {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }

  // ── gwscli ──

  gwscli(action: 'install' | 'check' | 'remove'): void {
    if (this.busy() || (action === 'remove' && !confirm(this.translate.instant('herramientas.drive.large.removeConfirm')))) return;
    this.working.set(action);
    this.busy.set(true);
    this.error.set('');
    this.api.driveGwscli(action).subscribe({
      next: d => { this.busy.set(false); this.working.set(null); this.newer.set(action === 'check' ? !!d.gwscliUpdate : null); this.apply(d); },
      error: e => { this.busy.set(false); this.working.set(null); this.error.set(this.errorText(e)); },
    });
  }
  megabytes(bytes: number): string { return (bytes / 1024 / 1024).toFixed(1); }

  // ── Accounts ──

  toggleEnabled(): void {
    const d = this.d();
    if (d) this.run(this.api.saveDriveIntegration({ enabled: !d.enabled }));
  }

  disconnect(a: DriveAccount): void {
    if (this.busy() || !confirm(this.translate.instant('herramientas.drive.disconnectConfirm', { email: a.email }))) return;
    this.run(this.api.disconnectDriveAccount(a.id));
  }

  /** Asks Google's server again, once the user changed something in Google Cloud. */
  check(a: DriveAccount): void { if (!this.busy()) this.run(this.api.checkDriveAccount(a.id)); }

  addAgent(a: DriveAccount, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const id = select.value;
    select.value = '';
    if (id && !a.agents.includes(id)) this.setAgents(a, [...a.agents, id]);
  }
  removeAgent(a: DriveAccount, id: string): void { this.setAgents(a, a.agents.filter(x => x !== id)); }
  private setAgents(a: DriveAccount, agents: string[]): void {
    this.run(this.api.saveDriveIntegration({ accounts: [{ id: a.id, agents }] }), () => this.flash());
  }

  agentName(id: string): string { return this.agents().find(a => a.id === id)?.name ?? id; }
  initial(a: DriveAccount): string { return (a.name || a.email || '?').charAt(0).toUpperCase(); }
  dateOf(a: DriveAccount): string {
    try { return new Date(a.connectedAt).toLocaleDateString(this.translate.currentLang() || undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return a.connectedAt.slice(0, 10); }
  }

  private flash(): void { this.saved.set(true); setTimeout(() => this.saved.set(false), 2000); }

  private errorText(e: any): string {
    const code = String(e?.error?.error ?? '');
    // What both Google cards can say is written once, in Gmail's texts.
    for (const card of ['drive', 'gmail']) {
      const key = `herramientas.${card}.errors.${code}`;
      const text = code ? this.translate.instant(key) : key;
      if (text !== key) return text;
    }
    return String(e?.error?.message || e?.message || this.translate.instant('herramientas.gmail.errors.generic'));
  }
}
