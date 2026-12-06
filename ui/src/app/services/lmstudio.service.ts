import { Injectable, inject, signal } from '@angular/core';
import { ApiService, LmStudioState } from './api.service';

// LM Studio's models and the one in use, shared by the selector in the chat header and the
// one in Settings. One model is active for every agent on "LM Studio"; choosing another
// unloads the one in memory and loads the new one.
@Injectable({ providedIn: 'root' })
export class LmStudioService {
  private api = inject(ApiService);

  readonly state = signal<LmStudioState | null>(null);
  /** The key of the model being loaded by this window, if any. */
  readonly switching = signal<string | null>(null);
  /** The code of the last failed change (unreachable, unauthorized, busy, failed…); empty when none. */
  readonly failure = signal('');

  refresh(): void {
    this.api.getLmStudio().subscribe({
      next: s => {
        this.state.set(s);
        // A change started from another window is still a change in progress here.
        if (!this.switching() || !s.switching) this.switching.set(s.switching);
      },
      error: () => {},
    });
  }

  choose(key: string, done?: () => void): void {
    if (this.switching()) return;
    this.switching.set(key);
    this.failure.set('');
    this.api.setLmStudioModel(key).subscribe({
      next: () => { this.switching.set(null); this.refresh(); done?.(); },
      error: err => {
        this.switching.set(null);
        this.failure.set(typeof err?.error?.error === 'string' ? err.error.error : 'failed');
        this.refresh();
      },
    });
  }
}
