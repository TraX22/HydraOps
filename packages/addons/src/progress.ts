/**
 * What an agent is doing while a task runs, for the chat's "working" row.
 *
 * Every tool call already goes through the registry (see instrumentTool), so the steps
 * come from there: a tool starting (with the query, page, skill or repo it works on),
 * the model thinking between tools, a call held for the user's approval. The worker
 * persists the list on the task (tasks.progress); the chat reads it with the history it
 * already polls. The labels are built by the UI (localized), from the tool name and ref.
 */
import { redactSecrets } from './guard.js';
import type { VaultSummary } from './vault.js';

export interface ProgressStep {
  kind: 'thinking' | 'tool' | 'held' | 'wait';
  /** Tool name for tool / held / wait steps. */
  tool?: string;
  /** What the tool works on: the search query, the page, the skill, the repo… */
  ref?: string;
  at: string;
}

export interface TaskProgress {
  startedAt: string;
  steps: ProgressStep[];
  /** Documents kept whole in the task vault so far (see vault.ts). */
  vault?: VaultSummary;
}

/** Called by the registry around each tool call. */
export type ToolProgressSink = (event: 'start' | 'end' | 'held', toolName: string, args?: unknown) => void;

const MAX_STEPS = 40;
const MAX_REF = 120;
const WRITE_EVERY_MS = 700;

const clipRef = (v: string) => {
  const t = redactSecrets(v.replace(/\s+/g, ' ').trim());
  return t.length > MAX_REF ? t.slice(0, MAX_REF - 1) + '…' : t;
};

/** The one argument that says what a call is about, for the step's label. */
export function progressRef(toolName: string, args: unknown): string | undefined {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string) : undefined);
  if (toolName === 'vault_note') return str('text') ? clipRef(str('text')!) : undefined;
  if (toolName === 'vault_read' || toolName === 'vault_find') {
    const doc = typeof a['n'] === 'number' ? `#${a['n']}` : '';
    const what = toolName === 'vault_read' ? str('section') : str('query');
    const ref = [doc, what ? (toolName === 'vault_find' ? `«${what}»` : what) : ''].filter(Boolean).join(' · ');
    return ref ? clipRef(ref) : undefined;
  }
  if (toolName.startsWith('github')) {
    const repo = str('owner') && str('repo') ? `${str('owner')}/${str('repo')}` : str('repo') ?? str('query') ?? str('path');
    return repo ? clipRef(repo) : undefined;
  }
  if (toolName === 'git_read' || toolName === 'git_write' || toolName === 'git_sync') {
    const what = [str('action'), str('branch') ?? str('name') ?? str('ref')].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('project_')) {
    const what = [str('action'), str('path') ?? str('query')].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('calendar_')) {
    const what = str('title') ?? str('id') ?? [str('from'), str('to')].filter(Boolean).join('→');
    return what ? clipRef(what) : undefined;
  }
  if (toolName === 'connection_file') {
    // The host, never the address: a signed address is a permission.
    let host = ''; try { host = new URL(str('url') ?? '').host; } catch { /* no address */ }
    const what = [str('action'), str('file') ?? str('name'), host && `(${host})`].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName === 'make_pdf') {
    const what = str('filename') ?? str('title') ?? str('file');
    return what ? clipRef(what) : undefined;
  }
  if (toolName === 'image_edit') {
    const what = [str('action'), str('file') ?? str('output')].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('civitai')) {
    const v = str('query') ?? str('file') ?? (typeof a.model_id === 'number' ? `#${a.model_id}` : undefined) ?? (typeof a.version_id === 'number' ? `v${a.version_id}` : undefined);
    return v ? clipRef(v) : undefined;
  }
  if (toolName.startsWith('x_')) {
    const what = [str('action'), str('query') ?? str('name') ?? str('username') ?? str('list') ?? str('place') ?? str('id'), str('account') ? `as @${str('account')}` : undefined].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('gmail_')) {
    const what = [str('action'), str('query') ?? str('id'), str('account') ? `as ${str('account')}` : undefined].filter(Boolean).join(' ');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('drive_')) {
    const what = toolName === 'drive_create' || toolName === 'drive_change'
      ? [str('action') ?? str('kind'), str('name') ?? str('file')].filter(Boolean).join(' ')
      : toolName === 'drive_append' || toolName === 'drive_edit' ? str('range') ?? str('find') ?? str('tab') ?? str('id')
      : str('text') ?? str('name') ?? str('range') ?? str('tab') ?? str('id') ?? str('kind') ?? str('folder');
    return what ? clipRef(what) : undefined;
  }
  if (toolName.startsWith('huggingface')) {
    const repo = str('repo') ?? str('dataset') ?? str('query') ?? str('name') ?? str('path');
    return repo ? clipRef(repo) : undefined;
  }
  const url =str('url') ?? str('videoUrl') ?? str('video_url') ?? str('link');
  if (url) {
    try { const u = new URL(url); return clipRef(u.hostname.replace(/^www\./, '') + (u.pathname !== '/' ? u.pathname : '')); } catch { return clipRef(url); }
  }
  const v = str('query') ?? str('q') ?? str('name') ?? str('agent') ?? str('title') ?? str('prompt') ?? str('text');
  return v ? clipRef(v) : undefined;
}

/**
 * Keeps the step list of one task and persists it (throttled: at most one write every
 * 0.7 s, the last state always written). `persist` failures are ignored: progress is
 * a courtesy, it must never break a task.
 */
export function createProgressTracker(persist: (p: TaskProgress) => unknown) {
  const now = () => new Date().toISOString();
  const state: TaskProgress = { startedAt: now(), steps: [{ kind: 'thinking', at: now() }] };
  const snapshot = (): TaskProgress => ({ startedAt: state.startedAt, steps: [...state.steps], ...(state.vault ? { vault: { ...state.vault } } : {}) });
  let lastWrite = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const write = () => {
    timer = null;
    lastWrite = Date.now();
    try { Promise.resolve(persist(snapshot())).catch(() => {}); } catch { /* ignore */ }
  };
  const schedule = () => {
    if (timer) return;
    const wait = Math.max(0, WRITE_EVERY_MS - (Date.now() - lastWrite));
    timer = setTimeout(write, wait);
  };
  const push = (step: ProgressStep) => {
    state.steps.push(step);
    // Keep the first step (the start) and the latest ones.
    if (state.steps.length > MAX_STEPS) state.steps.splice(1, state.steps.length - MAX_STEPS);
    schedule();
  };

  // Models call tools in parallel: "thinking" only once none is still running.
  let running = 0;
  const sink: ToolProgressSink = (event, toolName, args) => {
    if (event === 'start') { running++; push({ kind: 'tool', tool: toolName, ref: progressRef(toolName, args), at: now() }); }
    else if (event === 'held') push({ kind: 'held', tool: toolName, ref: progressRef(toolName, args), at: now() });
    else {
      running = Math.max(0, running - 1);
      if (running === 0 && state.steps.at(-1)?.kind !== 'thinking') push({ kind: 'thinking', at: now() });
    }
  };

  write();
  return {
    sink,
    snapshot,
    /** A tool is waiting for a job to finish (see repeat-interval.ts): one step, kept up to date. */
    wait: (toolName: string, status: string) => {
      const step: ProgressStep = { kind: 'wait', tool: toolName, ref: status ? clipRef(status) : undefined, at: now() };
      const tail = state.steps.at(-1);
      if (tail?.kind === 'wait' && tail.tool === toolName) { state.steps[state.steps.length - 1] = { ...step, at: tail.at }; schedule(); }
      else push(step);
    },
    /** The vault grew: the chat's counter follows. */
    vault: (summary: VaultSummary) => { state.vault = { ...summary }; schedule(); },
    /** Stops pending writes (the task finished; the final result replaces the typing row). */
    stop: () => { if (timer) { clearTimeout(timer); timer = null; } },
  };
}
