/**
 * tools-on-demand.ts — the model gets an index of its tools, not every definition.
 *
 * An agent with a few connections carries 40k+ tokens of tool schemas in EVERY call, even
 * to answer "hi". Above a threshold the full definitions stay out of the call: the model
 * gets a compact index (name and a one-line summary, grouped by connection) plus one tool,
 * `load_tools`, that brings the full definition of the ones it names into the next step.
 * The AI SDK sends only the active tools' schemas (`activeTools` in prepareStep); the
 * tool map stays complete, so execution, approvals and the guard do not change.
 *
 * What is active from the start: `load_tools`, `remember` and `connection_file` (see ALWAYS_LOADED), what the same
 * chat's previous task ended with (see CARRY_MAX), the calls a continuation carries, and any
 * connection or tool named in the user's message. A tool the model calls stays active for the
 * rest of the task, and for the tasks of the chat that follow.
 */
import { z } from "zod";
import { tool } from "ai";
import type { HydraTool } from "./types.js";

export const LOAD_TOOL_NAME = "load_tools";
/** Below this many tools everything is sent as before: an index would not pay for itself. */
export const ON_DEMAND_MIN_TOOLS = 12;
/** A connection is loaded whole (named in the message, or asked for by `group`) only up to this many tools; past it, the model picks. */
export const PRELOAD_GROUP_MAX = 15;
/**
 * How many tools a task hands on to the next task of its chat: what it ended with, the most
 * recently used first. A chat that starts every task with what the one before had called
 * changes its tool list on nearly every message (a question answered without tools empties
 * it): the list is at the start of the request, so no provider reads the conversation from
 * its cache, and the model spends a whole round on `load_tools` to get back a tool it had two
 * messages ago. Past this many the ones not used for longest are left behind. A local model
 * has a small window and pays every definition in time: it hands on fewer.
 */
export const CARRY_MAX = 12;
export const CARRY_MAX_LOCAL = 6;
const SUMMARY_MAX = 90;
/**
 * Loaded in every task that has them. `remember`: the moment to save something is the turn the
 * user says it, and an agent that has to load the tool first (one more step, the whole prompt
 * again) tends to answer "noted" and save nothing. Its definition is small, and being there
 * from the first step it never changes the tool list mid-task.
 * `connection_file`: the moment to save a file is the turn a connection hands its link over.
 * With only its line in the index, a model that had the link wrote it into its reply and
 * ended there: the file never reached the chat, and the link expired.
 */
export const ALWAYS_LOADED = ["remember", "connection_file"];

/**
 * In the system prompt, what follows this mark changes from one task to the next (which tools
 * the task starts with); what comes before is the same for every task of the agent. The model
 * layer puts the part after it last and, where the provider lets it, caches the rest on its
 * own (@hydraops/llm carries the same text: SYSTEM_VOLATILE_MARK).
 */
export const SYSTEM_VOLATILE_MARK = "\n<<<hydraops:what-follows-changes-between-tasks>>>\n";

/**
 * A worker's system prompt from its parts: first what is the same for every task of the agent
 * (who it is, its skills, the tools index), then the mark, then what belongs to this task or
 * changes on its own (the tools loaded now, the calendar's next days, the plan, what a
 * scheduled task already delivered, the vault, the files of the conversation). One changed
 * line in the first part costs the whole prompt its cache; in the second it costs that line.
 * `toolsSection` is setupToolsOnDemand's promptSection, which carries both kinds.
 */
export function systemPromptOf(stable: (string | undefined | null)[], volatile: (string | undefined | null)[], toolsSection = ""): string {
  const at = toolsSection.indexOf(SYSTEM_VOLATILE_MARK);
  const index = at < 0 ? toolsSection : toolsSection.slice(0, at);
  const loaded = at < 0 ? "" : toolsSection.slice(at + SYSTEM_VOLATILE_MARK.length);
  const tail = [loaded, ...volatile].map((p) => p ?? "").join("").replace(/^\s+/, "");
  return stable.map((p) => p ?? "").join("") + index + (tail ? SYSTEM_VOLATILE_MARK + tail : "");
}

export interface ToolIndexEntry {
  name: string;
  /** The connection's name, or "Native" / "Add-ons". */
  group: string;
  summary: string;
}

/** The first sentence of a description, without the "[From X]:" prefix, cut at SUMMARY_MAX. */
export function summarize(description: string): string {
  let s = String(description ?? "").replace(/^\[From [^\]]*\]:\s*/i, "").replace(/\s+/g, " ").trim();
  const m = s.match(/^(.{12,}?[.!?])(\s|$)/);
  if (m) s = m[1];
  if (s.length > SUMMARY_MAX) s = s.slice(0, SUMMARY_MAX - 1).replace(/\s+\S*$/, "") + "…";
  return s;
}

export interface IndexSources {
  nativeTools: Map<string, HydraTool>;
  mcpTools: Map<string, HydraTool>;
  serverOfTool: (toolName: string) => string | undefined;
}

/** The index of the tools this task may use, in the order given. */
export function buildToolIndex(src: IndexSources, allowedNames: string[]): ToolIndexEntry[] {
  const out: ToolIndexEntry[] = [];
  for (const name of allowedNames) {
    const nt = src.nativeTools.get(name);
    if (nt) { out.push({ name, group: nt.source === "my_addons" ? "Add-ons" : "Native", summary: summarize(nt.description) }); continue; }
    const mt = src.mcpTools.get(name);
    if (mt) out.push({ name, group: src.serverOfTool(name) ?? "MCP", summary: summarize(mt.description) });
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Tools the user's own words point at: a connection whose name (or its first five letters,
 * "comfy", "blend") appears in the message, or a tool named by its own words
 * ("run workflow"). A connection named in the message comes along whole when it is small
 * (PRELOAD_GROUP_MAX); a big one would bring back the very cost this avoids, so there the
 * model loads what it needs.
 */
/** The connections the user's message names (by name or its first five letters), whatever their size. */
export function namedGroups(index: ToolIndexEntry[], text: string): string[] {
  const t = ` ${norm(text)} `;
  if (t.trim().length < 3) return [];
  const out: string[] = [];
  for (const g of new Set(index.map((e) => e.group))) {
    if (g === "Native" || g === "Add-ons") continue;
    const n = norm(g).replace(/\s+/g, "");
    const stem = n.replace(/[^a-z]/g, "").slice(0, 5);
    if ((n.length >= 3 && t.replace(/\s+/g, "").includes(n)) || (stem.length >= 4 && t.includes(stem))) out.push(g);
  }
  return out;
}

export function preloadFromText(index: ToolIndexEntry[], text: string): string[] {
  const t = ` ${norm(text)} `;
  if (t.trim().length < 3) return [];
  const picked = new Set<string>();
  for (const g of namedGroups(index, text)) {
    const members = index.filter((e) => e.group === g);
    if (members.length <= PRELOAD_GROUP_MAX) for (const e of members) picked.add(e.name);
  }
  for (const e of index) {
    const prefix = e.group === "Native" || e.group === "Add-ons" ? "" : norm(e.group).replace(/\s+/g, "_") + "_";
    const short = e.name.startsWith(prefix) ? e.name.slice(prefix.length) : e.name;
    const words = norm(short.replace(/_/g, " "));
    if (words.length >= 6 && t.includes(` ${words} `)) picked.add(e.name);
  }
  return [...picked];
}

export interface ToolLoader {
  /** Names whose full definition the model sees now (always includes load_tools). */
  active(): string[];
  load(names: string[]): { loaded: string[]; unknown: string[] };
  /** A small connection's tools, loaded; a big one is not loaded (see `listGroup`). */
  loadGroup(group: string): string[];
  /** A connection's index lines, for the model to pick from; null when there is none by that name. */
  listGroup(group: string): ToolIndexEntry[] | null;
  /** A tool the model called: it stays loaded. */
  touched(name: string): void;
  /** One more model step (the step clock behind `summary().steps`). */
  tick(): void;
  /** The index for the system prompt. */
  promptSection(): string;
  /** The `load_tools` tool for the AI SDK. */
  aiTool(): any;
  /** `carry`: what the next task of the chat starts with (see CARRY_MAX). */
  summary(): { total: number; preloaded: string[]; loaded: string[]; steps: number; carry: string[] };
}

export function createToolLoader(index: ToolIndexEntry[], preload: string[] = [], opts: { carry?: { max: number; except?: string[] } } = {}): ToolLoader {
  const known = new Map(index.map((e) => [e.name, e]));
  const preloaded = [...new Set(preload.filter((n) => known.has(n)))];
  // Active tool → the step it was last loaded or called at.
  const active = new Map<string, number>(preloaded.map((n) => [n, 0]));
  const loadedByModel: string[] = [];
  let step = 0;

  const activate = (n: string) => {
    if (!active.has(n) && !loadedByModel.includes(n) && !preloaded.includes(n)) loadedByModel.push(n);
    active.set(n, step);
  };
  const load = (names: string[]) => {
    const loaded: string[] = [];
    const unknown: string[] = [];
    for (const raw of names ?? []) {
      const n = String(raw).trim();
      if (!n) continue;
      if (known.has(n)) { activate(n); loaded.push(n); }
      else unknown.push(n);
    }
    return { loaded, unknown };
  };
  const listGroup = (group: string) => {
    const g = norm(group).replace(/\s+/g, "");
    const members = index.filter((e) => norm(e.group).replace(/\s+/g, "") === g);
    return members.length ? members : null;
  };
  const loadGroup = (group: string) => {
    const members = listGroup(group);
    if (!members || members.length > PRELOAD_GROUP_MAX) return [];
    return load(members.map((e) => e.name)).loaded;
  };

  return {
    active: () => [LOAD_TOOL_NAME, ...active.keys()],
    load,
    loadGroup,
    listGroup,
    touched: (name) => { if (known.has(name)) activate(name); },
    // A loaded tool stays loaded for the rest of the task. Unloading idle ones (3 steps
    // without a call, until 0.1.58) saved a few hundred tokens of definitions per step and
    // cost the whole prompt cache: the tool list is the first thing in the request, so any
    // change to it makes the provider re-read the entire conversation at the full price
    // (measured on a Blender task with Opus: 50,000 full-price tokens to save 500).
    tick: () => { step++; },
    promptSection: () => {
      const groups = new Map<string, ToolIndexEntry[]>();
      for (const e of index) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
      const lines = [...groups.entries()].map(([g, es]) => `${g} (${es.length}): ${es.map((e) => `${e.name} — ${e.summary}`).join(" · ")}`);
      // In one order whatever order they were loaded in: the same tools are the same line.
      const loaded = [...active.keys()].sort();
      return [
        "",
        "",
        `## Tools (${index.length})`,
        `Only the tools listed as loaded carry their full definition right now. To use any other, call \`${LOAD_TOOL_NAME}\` with the names of the ones you need (several at once is fine); they are available from your next step and stay loaded for the rest of the task. Load in one call everything you are going to use, not one tool at a time: every load makes the next step more expensive. Do not say a tool is missing: load it.`,
        ...lines,
      ].join("\n") + SYSTEM_VOLATILE_MARK + `Tools loaded now: ${loaded.length ? loaded.join(", ") : "none"}.`;
    },
    aiTool: () => tool({
      description: "Loads the full definition of the tools you name from the index so you can call them in your next step. Name only the ones you are going to use.",
      inputSchema: z.object({
        names: z.array(z.string()).optional().describe("Tool names from the index"),
        group: z.string().optional().describe(`A connection name from the index: a small one (up to ${PRELOAD_GROUP_MAX} tools) is loaded whole; for a bigger one you get its list to pick from`),
      }),
      execute: async ({ names, group }: { names?: string[]; group?: string }) => {
        const r = load(names ?? []);
        const members = group ? listGroup(group) : null;
        const fromGroup = group ? loadGroup(group) : [];
        const all = [...new Set([...r.loaded, ...fromGroup])];
        const parts: string[] = [];
        if (all.length) parts.push(`Loaded: ${all.join(", ")}. Call them now.`);
        if (group && !members) parts.push(`No connection named "${group}" in the index.`);
        else if (group && members && !fromGroup.length) {
          parts.push(`${members[0].group} has ${members.length} tools, too many to load at once. Call ${LOAD_TOOL_NAME} again with the names of the ones you need:\n${members.map((e) => `- ${e.name} — ${e.summary}`).join("\n")}`);
        }
        if (r.unknown.length) parts.push(`Not in the index: ${r.unknown.join(", ")}.`);
        if (!parts.length) parts.push("Nothing to load: give names or a group from the index.");
        return parts.join(" ");
      },
    }),
    summary: () => {
      // What the next task of the chat starts with: the tools called or loaded in this task
      // first (the latest first), then the ones it only carried, in the order it got them.
      const except = new Set(opts.carry?.except ?? []);
      const carry = [...active.entries()].filter(([n]) => !except.has(n)).sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, opts.carry?.max ?? CARRY_MAX);
      return { total: index.length, preloaded, loaded: [...loadedByModel], steps: step, carry };
    },
  };
}

export interface OnDemandSetup {
  loader: ToolLoader;
  /** What the worker merges into the AI SDK tool map. */
  tools: Record<string, any>;
  /** Appended to the system prompt. */
  promptSection: string;
  /**
   * For generateText, given the tool map the worker finally passes: the active names per
   * step (the loaded ones plus everything the index does not know, such as the vault tools
   * or propose_plan, which must never be filtered out), the touch hook and the uncounted tool.
   */
  llmOptionsFor(toolMap: Record<string, any> | undefined): { activeTools: () => string[]; onToolCalled: (name: string) => void; uncountedTools: string[]; loadToolName: string; stableTools: string[] };
}

/**
 * Everything a worker needs, or null when the index is not worth it: the feature is off,
 * or the agent has at most ON_DEMAND_MIN_TOOLS tools.
 */
export function setupToolsOnDemand(opts: {
  sources: IndexSources;
  allowedNames: string[];
  enabled: boolean;
  /** The user's message (connections and tools named in it get preloaded). */
  text?: string;
  /** Tools to start loaded: the calls a continuation carries. */
  preload?: string[];
  /** Tools every task of this chat starts with (a project's own): loaded like `preload`, and part of the list that never changes. */
  stablePreload?: string[];
  /** What the chat's previous task handed on (its `carry`, or the tools it called): preloaded unless the message names a connection they are not from. */
  previousTask?: string[];
  /** This task continues the previous one after the user's decision: the same piece of work, so
   *  everything it handed on stays, whatever connection the text of the continuation names. */
  continues?: boolean;
  /** How many tools this task takes from the previous one and hands on (CARRY_MAX; fewer for a local model). */
  carryMax?: number;
  minTools?: number;
}): OnDemandSetup | null {
  const min = opts.minTools ?? ON_DEMAND_MIN_TOOLS;
  if (!opts.enabled || opts.allowedNames.length <= min) return null;
  const index = buildToolIndex(opts.sources, opts.allowedNames);
  if (index.length <= min) return null;
  const groupOf = new Map(index.map((e) => [e.name, e.group]));
  const named = new Set(namedGroups(index, opts.text ?? ""));
  // "Mirá el modelo en Blender" after a ComfyUI task: the ComfyUI tools stay out.
  const carryMax = Math.max(0, opts.carryMax ?? CARRY_MAX);
  // A continuation is not a new subject: its text names the tool that was just decided, and
  // that must not drop the other tools the work was using (the one that saves the file a
  // connection just linked to, for one).
  const previous = (opts.previousTask ?? []).filter((n) => opts.continues || !named.size || named.has(groupOf.get(n) ?? "")).slice(0, carryMax);
  const loader = createToolLoader(index, [...ALWAYS_LOADED, ...(opts.stablePreload ?? []), ...(opts.preload ?? []), ...previous, ...preloadFromText(index, opts.text ?? "")],
    { carry: { max: carryMax, except: [...ALWAYS_LOADED, ...(opts.stablePreload ?? [])] } });
  // What every task of this agent in this chat starts with, whatever came before or is asked.
  const stable = [LOAD_TOOL_NAME, ...ALWAYS_LOADED, ...(opts.stablePreload ?? [])];
  const inIndex = new Set(index.map((e) => e.name));
  return {
    loader,
    tools: { [LOAD_TOOL_NAME]: loader.aiTool() },
    promptSection: loader.promptSection(),
    llmOptionsFor: (toolMap) => {
      const outside = Object.keys(toolMap ?? {}).filter((n) => !inIndex.has(n));
      // activeTools runs once before every model step: that is the step clock.
      return { activeTools: () => { loader.tick(); return [...new Set([...loader.active(), ...outside])]; }, onToolCalled: (n) => loader.touched(n), uncountedTools: [LOAD_TOOL_NAME], loadToolName: LOAD_TOOL_NAME, stableTools: [...new Set([...stable, ...outside])] };
    },
  };
}
