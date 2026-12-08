import { Injectable, inject, signal } from '@angular/core';
import { ApiService, LmStudioState } from './api.service';

// LM Studio's models and the one in use, shared by the selector in the chat header and the
// one in Settings. One model is active for every agent on "LM Studio"; choosing another
// unloads the one in memory and loads the new one.
/** Under this many tokens a task of an agent with tools may not fit. */
export const LMSTUDIO_SMALL_CONTEXT = 16384;

@Injectable({ providedIn: 'root' })
export class LmStudioService {
  private api = inject(ApiService);

  readonly state = signal<LmStudioState | null>(null);
  /** The key of the model being loaded by this window, if any. */
  readonly switching = signal<string | null>(null);
  /** The code of the last failed change (unreachable, unauthorized, busy, failed…); empty when none. */
  readonly failure = signal('');

  /** A change asked for by this window is in progress: its own answer ends it. */
  private own = false;
  private again: ReturnType<typeof setTimeout> | null = null;

  refresh(): void {
    this.api.getLmStudio().subscribe({
      next: s => {
        this.state.set(s);
        // A change started from another window is still a change in progress here.
        if (!this.switching() || !s.switching) this.switching.set(s.switching);
        // A change this window did not start (another window, or this one before a reload of
        // the page) ends without telling it: ask again until it is over.
        if (s.switching && !this.own && !this.again) {
          this.again = setTimeout(() => { this.again = null; this.refresh(); }, 2000);
        }
      },
      error: () => {},
    });
  }

  /** `reload`: a model already in memory is unloaded and loaded again (how a new context reaches it). */
  choose(key: string, done?: () => void, reload = false): void {
    if (this.switching()) return;
    this.switching.set(key);
    this.own = true;
    this.failure.set('');
    this.api.setLmStudioModel(key, reload).subscribe({
      next: () => { this.own = false; this.switching.set(null); this.refresh(); done?.(); },
      error: err => {
        this.own = false;
        this.switching.set(null);
        this.failure.set(typeof err?.error?.error === 'string' ? err.error.error : 'failed');
        this.refresh();
      },
    });
  }
}
