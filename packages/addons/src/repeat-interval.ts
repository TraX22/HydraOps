/**
 * A minimum interval between repeats of the same call to a connection.
 *
 * A service that works in the background (a 3D model, a render, an export) is asked "done
 * yet?" with a tool that answers at once. A model asks four or five times in as many
 * seconds, reads "in progress" each time and gives up, seconds before the job ends. So the
 * same call to a connection, made again right after itself with the same arguments, is held
 * back until some time has passed since its last answer: 5 s, then 10, 20, and 30 from
 * there on. Time already spent (the model thinking, another wait) counts, and a call with
 * anything that may have changed something in between starts over, so a tool used again
 * after the work moved on (a screenshot after an edit) never waits. Other plain reads in
 * between do not start over: a model that asks two status tools in turn is still repeating
 * each of them.
 *
 * And when the repeat brings the same answer again, still saying the job is under way, the
 * model has nothing to decide: HydraOps keeps making the call itself, every 15 to 30 s, and
 * hands the answer back once it changes (finished, failed) or stops saying "in progress".
 * A ten-minute job then costs the model two rounds, not twenty. Only a tool classified as a
 * plain read is asked again this way: one that changes something, or that nobody classified,
 * is never called more times than the model called it. A task waits 15 minutes in all, both
 * ways counted, and a cancelled task stops waiting at once.
 */
import type { HydraTool, ToolContext } from './types.js';

export const REPEAT_GAPS_MS = [5_000, 10_000, 20_000, 30_000];
export const REPEAT_BUDGET_MS = 900_000;
/** Between the calls HydraOps makes on its own while a job is under way. */
export const POLL_GAPS_MS = [15_000, 20_000, 30_000];
const MAX_STATUS_CHARS = 20_000;
/** How many different calls are remembered at once. */
const RECENT_CALLS = 6;

const textOf = (r: unknown): string => { if (typeof r === 'string') return r; try { return JSON.stringify(r) ?? ''; } catch { return ''; } };

/**
 * An answer without what changes while nothing happened: every word that holds a digit (a
 * percentage, a time, a counter, most request ids). Two answers with the same shape say the
 * same thing.
 */
export const answerShape = (r: unknown): string =>
  textOf(r).toLowerCase().split(/[\s,;:=(){}\[\]"'<>|]+/).filter((w) => w && !/\d/.test(w)).join(' ');

const UNDER_WAY = /\b(in[ _-]?progress|running|pending|queued|queueing|submit|submitted|processing|waiting|generating|rendering|started|not (?:yet )?(?:done|ready|finished|complete[d]?))\b/i;
/** Says, in the words services use, that a job has not finished. */
export const saysUnderWay = (r: unknown): boolean => { const t = textOf(r); return t.length <= MAX_STATUS_CHARS && UNDER_WAY.test(t); };

/** The few words of an answer that say how far a job is, for the chat's working row. */
export function statusLine(r: unknown): string {
  const t = textOf(r);
  const parts: string[] = [];
  for (const m of t.matchAll(/"?\b(status|state|progress|stage|phase)\b"?\s*[:=]\s*"?([\w%.-]{1,24})/gi)) {
    const v = /progress/i.test(m[1]) && /^\d+(\.\d+)?$/.test(m[2]) ? `${m[2]}%` : m[2];
    if (!parts.includes(v)) parts.push(v);
    if (parts.length === 2) break;
  }
  if (!parts.some((x) => x.includes('%'))) { const pct = /\b\d{1,3}(?:\.\d+)?\s?%/.exec(t)?.[0]; if (pct) parts.push(pct.replace(/\s/g, '')); }
  return parts.join(' · ').slice(0, 60);
}

/** A tool somebody classified as a plain read: the only kind HydraOps calls again by itself. */
const plainRead = (t: HydraTool, args: unknown): boolean => {
  let r: any;
  try { r = typeof t.risk === 'function' ? t.risk(args) : t.risk; } catch { return false; }
  return !!r && !r.sensitive && !r.approval && !r.uploadHosts && r.basis !== 'unknown';
};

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

export const pollNote = (waitedMs: number, calls: number, changed: boolean, more: boolean): string =>
  `\n\n[HydraOps kept making this call for ${Math.round(waitedMs / 1000)} s (${calls} more time${calls === 1 ? '' : 's'}) while the answer stayed the same. ` +
  (changed ? 'This is the first answer that differs.]'
    : more ? 'The task was cancelled while waiting.]'
    : 'This task has used up its waiting time and the job is still not finished: tell the user, with what they need to ask again later (the job\'s id).]');

export const repeatNote = (waitedMs: number, more: boolean): string =>
  `\n\n[Repeated call: HydraOps waited ${Math.round(waitedMs / 1000)} s before making it.` +
  (more ? ' To keep waiting for a job to finish, make the same call again: each repeat waits longer, up to 30 s.]' : ' This task has used up its waiting time: if the job is still not finished, tell the user and let them ask again.]');

/** Sleeps, and wakes at once when the task is cancelled. */
const realSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (signal?.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

export function createRepeatSpacing(io: { now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; context?: ToolContext } = {}): RepeatSpacing {
  const now = io.now ?? Date.now;
  const sleep = io.sleep ?? realSleep;
  // The recent calls nothing has come between but plain reads, newest last.
  const recent = new Map<string, { endedAt: number; repeats: number; shape?: string }>();
  const remember = (key: string, e: { endedAt: number; repeats: number; shape?: string }) => {
    recent.delete(key); recent.set(key, e);
    while (recent.size > RECENT_CALLS) recent.delete(recent.keys().next().value as string);
  };
  let budget = REPEAT_BUDGET_MS;
  return {
    other: () => { recent.clear(); },
    spaced: (t) => ({
      ...t,
      execute: async (args: any, ctx?: any) => {
        const key = keyOf(t.name, args);
        // A call that may change something: whatever was asked before it is asked anew.
        const prev = recent.get(key);
        if (!plainRead(t, args)) recent.clear();
        const repeats = prev ? prev.repeats + 1 : 0;
        // The registry binds the task's context inside the tool: a call may arrive without it.
        const task: ToolContext | undefined = ctx ?? io.context;
        const signal = task?.signal;
        const before = prev?.shape;
        let waited = 0;
        if (prev && budget > 0) {
          const gap = REPEAT_GAPS_MS[Math.min(repeats, REPEAT_GAPS_MS.length) - 1];
          waited = Math.max(0, Math.min(gap - (now() - prev.endedAt), budget));
          if (waited > 0) { budget -= waited; await sleep(waited, signal); }
        }
        // While it runs, and if it throws, it still counts as the last call.
        remember(key, { endedAt: now(), repeats, shape: before });
        let shape = before;
        try {
          let result = await t.execute(args, ctx);
          shape = answerShape(result);
          // The same answer again, and it says the job is under way: the next calls are ours.
          const same = () => before !== undefined && shape === before && saysUnderWay(result);
          if (!(repeats > 0 && same() && plainRead(t, args) && budget > 0 && !signal?.aborted)) {
            return waited > 0 && typeof result === 'string' ? result + repeatNote(waited, budget > 0) : result;
          }
          let polled = 0, calls = 0;
          const note = (s: unknown) => { try { task?.waiting?.(t.name, statusLine(s)); } catch { /* a courtesy */ } };
          note(result);
          while (same() && budget > 0 && !signal?.aborted) {
            const gap = Math.min(POLL_GAPS_MS[Math.min(calls, POLL_GAPS_MS.length - 1)], budget);
            budget -= gap; polled += gap;
            await sleep(gap, signal);
            if (signal?.aborted) break;
            result = await t.execute(args, ctx);
            calls++;
            shape = answerShape(result);
            remember(key, { endedAt: now(), repeats, shape: before });
            note(result);
          }
          return typeof result === 'string' ? result + pollNote(waited + polled, calls, !same(), budget > 0) : result;
        } finally {
          remember(key, { endedAt: now(), repeats, shape });
        }
      },
    }),
  };
}
