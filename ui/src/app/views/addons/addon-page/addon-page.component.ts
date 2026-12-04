import { Component, ElementRef, OnDestroy, computed, effect, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService, AddonPackage, McpToolClass } from '../../../services/api.service';
import { ThemeService } from '../../../services/theme.service';

/** A call the page asked for, waiting for the user because its tool acts. */
interface PendingConfirm { id: number; tool: string; args: unknown; argsText: string; cls?: McpToolClass }

const CALLS_IN_FLIGHT = 4;
const ARGS_CHARS = 20_000;
const ACTS: ReadonlySet<string> = new Set(['acts', 'both', 'approve']);

/**
 * An add-on's own page. It runs in a frame sandboxed with scripts only, served with a policy
 * that lets it connect nowhere (see @hydraops/addons addon-page.ts). This component is the only
 * thing it talks to: it takes the page's calls by postMessage, passes on those of the add-on's
 * own tools, and asks the user here, outside the frame, before a tool that acts runs.
 */
@Component({
  selector: 'app-addon-page',
  standalone: true,
  imports: [TranslatePipe, RouterLink],
  template: `
    <div class="ap-wrap">
      <header class="ap-head">
        <a routerLink="/addons" class="ap-back">← {{ 'addonPage.back' | translate }}</a>
        <h1>{{ title() || folder }}</h1>
        @if (pkg(); as p) { <span class="ap-meta">{{ p.manifest?.title }} {{ p.manifest?.version }} · {{ 'addonPage.isolated' | translate }}</span> }
      </header>
      @if (error()) {
        <div class="ap-error" role="alert">{{ error()! | translate }}</div>
      } @else if (left()) {
        <div class="ap-error" role="alert">{{ 'addonPage.leftPage' | translate }} <button class="btn-secondary" (click)="reload()">{{ 'addonPage.reload' | translate }}</button></div>
      }
      <!-- The frame is made in code (openFrame), with its address set before it is in the page. -->
      <div #host class="ap-host" [hidden]="!!error() || left()"></div>
      @if (confirming(); as c) {
        <div class="ap-overlay">
          <div class="ap-confirm" role="alertdialog" aria-modal="true" [attr.aria-label]="'addonPage.confirmTitle' | translate">
            <strong>{{ 'addonPage.confirmTitle' | translate }}</strong>
            <span>{{ 'addonPage.confirmBody' | translate:{ addon: title() || folder, tool: c.tool } }}</span>
            <pre class="ap-args">{{ c.argsText }}</pre>
            <div class="ap-actions">
              <button class="btn-secondary" (click)="decide(false)">{{ 'common.cancel' | translate }}</button>
              <button class="btn-primary" (click)="decide(true)">{{ 'addonPage.run' | translate }}</button>
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; }
    .ap-wrap { display: flex; flex-direction: column; height: 100%; padding: 16px 24px; box-sizing: border-box; gap: 10px; position: relative; }
    .ap-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
    .ap-head h1 { font-size: 20px; margin: 0; }
    .ap-back { color: var(--text-secondary); text-decoration: none; font-size: 13px; }
    .ap-meta { color: var(--text-secondary); font-size: 12px; }
    .ap-host { flex: 1; display: flex; min-height: 0; }
    .ap-host[hidden] { display: none; }

    .ap-error { padding: 12px; border: 1px solid var(--danger, #d9534f); border-radius: 8px; display: flex; gap: 10px; align-items: center; }
    .ap-overlay { position: absolute; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: center; justify-content: center; z-index: 10; }
    .ap-confirm { background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 10px; padding: 16px 18px; max-width: 560px; width: 90%; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.25); }
    .ap-args { margin: 0; max-height: 260px; overflow: auto; font-size: 12px; background: var(--bg-surface-alt); color: var(--text-primary); padding: 8px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; }
    .ap-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .btn-primary { padding: 6px 16px; font-size: 13px; cursor: pointer; border: none; background: var(--accent, #3b82f6); color: white; border-radius: var(--radius-sm); }
    .btn-secondary { padding: 6px 16px; font-size: 13px; cursor: pointer; background: var(--bg-hover); color: var(--text-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-sm); }
  `],
})
export class AddonPageComponent implements OnDestroy {
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);
  private themes = inject(ThemeService);
  private host = viewChild<ElementRef<HTMLDivElement>>('host');
  /** The page's frame, made by openFrame. */
  private frameEl: HTMLIFrameElement | null = null;

  readonly folder = String(this.route.snapshot.paramMap.get('folder') ?? '');
  readonly pkg = signal<AddonPackage | null>(null);
  readonly title = signal('');
  readonly url = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** The frame navigated away from the add-on's page: it is closed. */
  readonly left = signal(false);
  private readonly queue = signal<PendingConfirm[]>([]);
  readonly confirming = computed(() => this.queue()[0] ?? null);
  private inFlight = 0;
  /** Loads of the frame: the first is the page; any other is another document, and closes it. */
  private loads = 0;
  /** The page said it is ready and got its key; a second "ready" is another document. */
  private readySeen = false;
  /** Given to this page when it is ready; every call must carry it. A document the frame is sent to later does not have it. */
  private key = '';
  /** Set the moment the page leaves: nothing more is passed to or taken from the frame. */
  private closed = false;
  private readonly onMessage = (e: MessageEvent) => this.handle(e);
  /** Calls that came before the add-on's tools were known: answered once they are. */
  private early: any[] = [];

  constructor() {
    window.addEventListener('message', this.onMessage);
    this.reload();
    this.api.getNativeAddons().subscribe({
      next: r => {
        this.pkg.set((r.packages ?? []).find(p => p.folder === this.folder) ?? null);
        const waiting = this.early; this.early = [];
        for (const m of waiting) this.call(m);
      },
      error: () => { const waiting = this.early; this.early = []; for (const m of waiting) this.reply(m.id, { error: 'the add-on could not be read' }); },
    });
    // The page follows the app's theme.
    effect(() => { const t = this.themes.theme(); this.post({ hydra: 1, op: 'theme', theme: t }); });
  }

  ngOnDestroy(): void { window.removeEventListener('message', this.onMessage); this.removeFrame(); }

  reload(): void {
    this.removeFrame();
    this.left.set(false);
    this.url.set(null);
    this.api.addonPage(this.folder).subscribe({
      next: r => {
        this.title.set(r.title);
        // The address is the API's own, under a ticket it just gave: never anything the page chose.
        if (!/^\/addon-pages\/[^/]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(r.url)) { this.error.set('addonPage.unavailable'); return; }
        this.url.set(r.url);
        this.openFrame(r.url);
      },
      error: e => this.error.set(e?.error?.error === 'no_page_file' ? 'addonPage.noFile' : 'addonPage.unavailable'),
    });
  }

  /**
   * The frame, made here with its address and sandbox set before it is in the page, so it never
   * loads an empty document first: its first load is the add-on's page.
   */
  private openFrame(url: string): void {
    const host = this.host()?.nativeElement;
    if (!host) return;
    this.loads = 0; this.readySeen = false; this.key = ''; this.closed = false;
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.className = 'ap-frame';
    // Made in code, it is outside the component's styles: its look is set here.
    Object.assign(f.style, { flex: '1', width: '100%', minHeight: '0', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md, 8px)', background: 'var(--bg-surface)' });
    f.title = this.title();
    f.src = url;
    f.addEventListener('load', () => this.onFrameLoad(f));
    this.frameEl = f;
    host.replaceChildren(f);
  }

  /**
   * A sandboxed page can still send its own frame to another address; no policy stops that.
   * The frame's second load is another document: the frame is closed, whatever the page said.
   * The helper's "leaving" (on pagehide) closes it earlier, while the page is still going.
   */
  private onFrameLoad(f: HTMLIFrameElement): void {
    if (f !== this.frameEl) return;
    this.loads++;
    if (this.loads > 1) this.closeFrame();
  }

  private closeFrame(): void {
    this.closed = true;
    this.key = '';
    this.queue.set([]);
    this.early = [];
    this.left.set(true);
    this.url.set(null);
    this.removeFrame();
  }

  private removeFrame(): void {
    this.frameEl?.remove();
    this.frameEl = null;
  }

  private post(msg: unknown): void {
    if (this.closed) return;
    // A sandboxed frame's origin is opaque, so no target origin can name it: what goes is only
    // ever this page's own answers, and nothing once the frame has left (closed).
    this.frameEl?.contentWindow?.postMessage(msg, '*');
  }

  private handle(e: MessageEvent): void {
    const win = this.frameEl?.contentWindow;
    // Only this page's frame: its origin is opaque ("null"), so its window is what identifies it.
    if (this.closed || !win || e.source !== win) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || m.hydra !== 1) return;
    if (m.op === 'leaving') { this.closeFrame(); return; }
    if (m.op === 'ready') {
      // One page, one ready: a second one is another document in the frame.
      if (this.readySeen) { this.closeFrame(); return; }
      this.readySeen = true;
      const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
      this.key = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      this.post({ hydra: 1, op: 'hello', key: this.key, theme: this.themes.theme() });
      return;
    }
    if (m.op !== 'call' || typeof m.id !== 'number') return;
    // Only with the key this page was given: a document the frame was sent to does not have it.
    if (!this.key || m.key !== this.key) return;
    if (!this.pkg()) { if (this.early.length < 20) this.early.push(m); else this.reply(m.id, { error: 'too many calls at once' }); return; }
    this.call(m);
  }

  private call(m: any): void {
    if (this.closed) return;
    const id = m.id;
    const tool = typeof m.tool === 'string' ? m.tool : '';
    const tools = this.pkg()?.tools ?? [];
    const t = tools.find(x => x.name === tool);
    if (!t) return this.reply(id, { error: `"${tool.slice(0, 60)}" is not a tool of this add-on` });
    let argsText = '';
    try { argsText = JSON.stringify(m.args ?? {}, null, 2); } catch { return this.reply(id, { error: 'the arguments cannot be sent' }); }
    if (!m.args || typeof m.args !== 'object' || Array.isArray(m.args) || argsText.length > ARGS_CHARS) return this.reply(id, { error: 'the arguments must be an object of at most 20000 characters' });
    if (ACTS.has(String(t.class))) {
      // One question at a time; a page that piles them up gets them refused.
      if (this.queue().length >= 3) return this.reply(id, { error: 'too many calls are waiting for the user' });
      this.queue.update(q => [...q, { id, tool, args: m.args, argsText: argsText.length > 4000 ? argsText.slice(0, 4000) + '\n…' : argsText, cls: t.class }]);
      return;
    }
    this.run(id, tool, m.args);
  }

  decide(yes: boolean): void {
    const c = this.confirming();
    if (!c) return;
    this.queue.update(q => q.slice(1));
    if (yes) this.run(c.id, c.tool, c.args);
    else this.reply(c.id, { error: 'the user cancelled it' });
  }

  private run(id: number, tool: string, args: unknown): void {
    if (this.inFlight >= CALLS_IN_FLIGHT) return this.reply(id, { error: 'too many calls at once' });
    this.inFlight++;
    this.api.addonPageCall(this.folder, tool, args).subscribe({
      // Answered only to the page that asked: once it left, post() passes nothing.
      next: r => { this.inFlight--; this.reply(id, { ok: r.ok, text: r.text, files: (r.files ?? []).map(f => ({ name: f.name, kind: f.kind, size: f.size })) }); },
      error: e => { this.inFlight--; this.reply(id, { error: e?.error?.detail || e?.error?.message || e?.error?.error || 'the call failed' }); },
    });
  }

  private reply(id: number, body: Record<string, unknown>): void { this.post({ hydra: 1, op: 'result', id, ...body }); }
}
