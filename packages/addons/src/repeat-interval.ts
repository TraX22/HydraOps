/**
 * A minimum interval between repeats of the same call to a connection.
 *
 * A service that works in the background (a 3D model, a render, an export) is asked "done
 * yet?" with a tool that answers at once. A model asks four or five times in as many
 * seconds, reads "in progress" each time and gives up, seconds before the job ends. So the
 * same call to a connection, made again right after itself with the same arguments, is held
 * back until some time has passed since its last answer: 5 s, then 10, 20, and 30 from
 * there on. Time already spent (the model thinking, another wait) counts, and a call with
 * anything else in between starts over, so a tool used again after the work moved on (a
 * screenshot after an edit) never waits. A task waits this way for 3 minutes in all.
 */
import type { HydraTool } from './types.js';

export const REPEAT_GAPS_MS = [5_000, 10_000, 20_000, 30_000];
export const REPEAT_BUDGET_MS = 180_000;

export interface RepeatSpacing {
  /** Any other call of the task: the next call of a connection is not a repeat. */
  other(): void;
  /** Wraps a connection's tool. */
  spaced(t: HydraTool): HydraTool;
}

const keyOf = (name: string, args: unknown): string => {
  const sorted = (v: any): any => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
  try { return name + ' ' + JSON.stringify(sorted(args ?? {})); } catch { return name + ' ?'; }
};

export const repeatNote = (waitedMs: number, more: boolean): string =>
  `\n\n[Repeated call: HydraOps waited ${Math.round(waitedMs / 1000)} s before making it.` +
  (more ? ' To keep waiting for a job to finish, make the same call again: each repeat waits longer, up to 30 s.]' : ' This task has used up its waiting time: if the job is still not finished, tell the user and let them ask again.]');

export function createRepeatSpacing(io: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): RepeatSpacing {
  const now = io.now ?? Date.now;
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: { key: string; endedAt: number; repeats: number } | null = null;
  let budget = REPEAT_BUDGET_MS;
  return {
    other: () => { last = null; },
    spaced: (t) => ({
      ...t,
      execute: async (args: any, ctx?: any) => {
        const key = keyOf(t.name, args);
        const repeats = last && last.key === key ? last.repeats + 1 : 0;
        let waited = 0;
        if (repeats > 0 && last && budget > 0) {
          const gap = REPEAT_GAPS_MS[Math.min(repeats, REPEAT_GAPS_MS.length) - 1];
          waited = Math.max(0, Math.min(gap - (now() - last.endedAt), budget));
          if (waited > 0) { budget -= waited; await sleep(waited); }
        }
        // While it runs, and if it throws, it still counts as the last call.
        last = { key, endedAt: now(), repeats };
        try {
          const result = await t.execute(args, ctx);
          return waited > 0 && typeof result === 'string' ? result + repeatNote(waited, budget > 0) : result;
        } finally {
          last = { key, endedAt: now(), repeats };
        }
      },
    }),
  };
}
