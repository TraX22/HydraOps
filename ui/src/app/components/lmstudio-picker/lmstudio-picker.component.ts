import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { LmStudioModel } from '../../services/api.service';
import { LMSTUDIO_SMALL_CONTEXT, LmStudioService } from '../../services/lmstudio.service';
import { IconComponent } from '../icon/icon.component';

// The model LM Studio has in use, with the list of the ones it has on disk to change it.
// Shown in the chat header when the open agent writes with LM Studio, and in Settings.
@Component({
  selector: 'app-lmstudio-picker',
  standalone: true,
  imports: [TranslatePipe, IconComponent],
  template: `
    <div class="lms" (keydown.escape)="open.set(false)">
      <button type="button" class="lms-btn" [class.open]="open()" (click)="toggle()" [attr.aria-expanded]="open()" aria-haspopup="listbox">
        <span class="lms-dot" [class.on]="activeLoaded()" [class.busy]="!!lms.switching()"></span>
        <span class="lms-brand">LM Studio</span>
        <span class="lms-name">
          @if (switchingModel(); as m) { {{ 'lmstudio.loading' | translate:{ name: m } }} }
          @else if (!lms.state()) { … }
          @else if (offline()) { {{ 'lmstudio.offline' | translate }} }
          @else if (activeName()) { {{ activeName() }} }
          @else { {{ 'lmstudio.choose' | translate }} }
        </span>
        @if (activeSmall() && !lms.switching()) { <app-icon class="lms-alert" name="alert" [title]="'lmstudio.smallContext' | translate" /> }
        <app-icon name="chevron-down" />
      </button>

      @if (open()) {
        <div class="lms-backdrop" (click)="open.set(false)"></div>
        <div class="lms-menu" [class.from-left]="menuSide() === 'left'" role="listbox">
          <div class="lms-head">{{ 'lmstudio.title' | translate }}</div>
          @if (lms.failure()) {
            <div class="lms-note error">{{ 'lmstudio.error.' + lms.failure() | translate }}</div>
          }
          @if (offline()) {
            <div class="lms-note error">{{ 'lmstudio.error.' + (lms.state()?.error || 'unreachable') | translate }}</div>
          } @else if (!models().length) {
            <div class="lms-note">{{ 'lmstudio.empty' | translate }}</div>
          }
          @for (m of models(); track m.key) {
            <button type="button" class="lms-item" role="option" [class.active]="m.key === active()" [attr.aria-selected]="m.key === active()"
                    [disabled]="!!lms.switching()" (click)="pick(m)">
              <span class="lms-check">@if (m.key === active()) { <app-icon name="check" /> }</span>
              <span class="lms-text">
                <span class="lms-model">{{ m.name }}</span>
                <span class="lms-meta">{{ size(m) }}@if (m.context && m.maxContext) { · {{ 'lmstudio.contextOf' | translate:{ used: k(m.context), max: k(m.maxContext) } }} } @else if (m.maxContext) { · {{ k(m.maxContext) }} }@if (m.vision) { · {{ 'lmstudio.vision' | translate }} }</span>
                @if (!m.toolUse) { <span class="lms-warn"><app-icon name="alert" /> {{ 'lmstudio.noTools' | translate }}</span> }
                @if (small(m)) { <span class="lms-warn lms-small"><app-icon name="alert" /> {{ 'lmstudio.smallContext' | translate }}</span> }
              </span>
              <span class="lms-state" [class.on]="m.loaded && lms.switching() !== m.key">
                @if (lms.switching() === m.key) { {{ 'lmstudio.loadingShort' | translate }} }
                @else if (m.loaded) { {{ 'lmstudio.loaded' | translate }} }
              </span>
            </button>
          }
          <div class="lms-foot">{{ 'lmstudio.hint' | translate }}</div>
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: inline-block; }
    .lms { position: relative; }
    .lms-btn {
      height: 32px; max-width: 420px; display: inline-flex; align-items: center; gap: 8px; padding: 0 10px 0 12px;
      border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-surface-alt);
      color: var(--text-primary); font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap;
    }
    .lms-btn:hover, .lms-btn.open { background: var(--bg-hover); }
    .lms-btn app-icon { color: var(--text-secondary); font-size: 14px; flex: none; }
    .lms-btn app-icon.lms-alert { color: #d97706; }
    .lms-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-secondary); opacity: .5; flex: none; }
    .lms-dot.on { background: #22c55e; opacity: 1; }
    .lms-dot.busy { background: #d97706; opacity: 1; animation: lms-pulse 1s ease-in-out infinite; }
    @keyframes lms-pulse { 50% { opacity: .35; } }
    .lms-brand { color: var(--text-secondary); }
    .lms-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .lms-backdrop { position: fixed; inset: 0; z-index: 49; }
    .lms-menu {
      position: absolute; right: 0; top: 38px; width: 340px; max-width: calc(100vw - 32px); max-height: 60vh; overflow-y: auto; z-index: 50;
      background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, .35); padding: 6px; text-align: left;
    }
    .lms-menu.from-left { right: auto; left: 0; }
    .lms-head { padding: 6px 10px 8px; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--text-secondary); }
    .lms-note { padding: 6px 10px 8px; font-size: 12px; color: var(--text-secondary); }
    .lms-note.error { color: #dc2626; }
    .lms-item {
      width: 100%; display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border: 0; border-radius: 7px;
      background: none; color: inherit; font: inherit; text-align: left; cursor: pointer;
    }
    .lms-item:hover:not(:disabled) { background: var(--bg-hover); }
    .lms-item.active { background: var(--accent-soft); }
    .lms-item:disabled { cursor: default; }
    .lms-item:disabled:not(.active) { opacity: .6; }
    .lms-check { width: 14px; flex: none; color: var(--accent); font-size: 13px; line-height: 18px; }
    .lms-text { flex: 1; min-width: 0; }
    .lms-model { display: block; font-size: 13px; font-weight: 500; color: var(--text-primary); overflow-wrap: anywhere; }
    .lms-item.active .lms-model { font-weight: 600; }
    .lms-meta { display: block; font-size: 11.5px; color: var(--text-secondary); margin-top: 2px; }
    .lms-warn { display: block; font-size: 11.5px; color: #d97706; margin-top: 2px; }
    .lms-state { font-size: 11px; color: var(--text-secondary); line-height: 18px; white-space: nowrap; }
    .lms-state.on { color: #22c55e; }
    .lms-foot { border-top: 1px solid var(--border-color); margin: 6px 4px 0; padding: 8px 6px 4px; font-size: 11.5px; color: var(--text-secondary); }
  `],
})
export class LmStudioPickerComponent implements OnInit {
  readonly lms = inject(LmStudioService);
  readonly open = signal(false);
  /** The edge of the button the menu hangs from: the right one in the chat header, where the
   *  button is at the right; the left one where the button starts a row, as in Settings. */
  readonly menuSide = input<'left' | 'right'>('right');

  readonly models = computed(() => this.lms.state()?.models ?? []);
  readonly active = computed(() => this.lms.state()?.active ?? '');
  readonly offline = computed(() => { const s = this.lms.state(); return !!s && s.configured && !s.reachable; });
  private readonly activeModel = computed(() => this.models().find(m => m.key === this.active()));
  /** The picked model by its name; by its key while the list is not there (LM Studio closed). */
  readonly activeName = computed(() => this.activeModel()?.name ?? this.active());
  readonly activeLoaded = computed(() => !!this.activeModel()?.loaded);
  /** The model in use is in memory with a context that is small for agents with tools. */
  readonly activeSmall = computed(() => { const m = this.activeModel(); return !!m && this.small(m); });
  readonly switchingModel = computed(() => {
    const key = this.lms.switching();
    return key ? (this.models().find(m => m.key === key)?.name ?? key) : '';
  });

  ngOnInit(): void { this.lms.refresh(); }

  toggle(): void {
    this.open.update(o => !o);
    if (this.open()) { this.lms.failure.set(''); this.lms.refresh(); }
  }

  pick(m: LmStudioModel): void {
    // The picked model that LM Studio dropped from memory is loaded again by choosing it.
    if (m.key === this.active() && m.loaded) { this.open.set(false); return; }
    this.lms.choose(m.key, () => this.open.set(false));
  }

  /** "19 GB": size on disk. */
  size(m: LmStudioModel): string {
    if (!m.sizeBytes) return '';
    const gb = m.sizeBytes / 1e9;
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
  }

  /** "128k": a number of tokens. */
  k(tokens: number): string {
    return `${Math.round(tokens / 1024)}k`;
  }

  small(m: LmStudioModel): boolean {
    return m.loaded && !!m.context && m.context < LMSTUDIO_SMALL_CONTEXT;
  }
}
