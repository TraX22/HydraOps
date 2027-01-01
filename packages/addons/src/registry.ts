import { noteConnectionLinks, saveNote } from './connection-links.js';
import { createRepeatSpacing } from './repeat-interval.js';
import type { AddonProblem } from './loader.js';
import type { LoadedAddon } from './addon-manifest.js';
import { harvestMediaFiles, connectionOrigins } from './harvest-files.js';
import { tool } from 'ai';
import { HydraTool, ToolContext, ToolKeyRequirement } from './types.js';
import { McpClientManager, McpServerStatus } from './mcp.js';
import type { ConnectionsView } from './project-connections.js';
import { guardTool } from './guard.js';
import { extractSources, extractSeenUrls, contentDigest, type ToolSourceSink } from './sources.js';
import { resolveToolRisk, type TaskSecurity, type ToolRisk } from './provenance.js';
import type { ToolProgressSink } from './progress.js';
import { createVaultTools, type TaskVault } from './vault.js';
import { resolveTaskPathsInArgs } from './task-paths.js';
import { hydraFor } from './hydra.js';
import { githubKeyEntry } from '@hydraops/config';

/**
 * Called once per tool invocation for usage tracking. `source` is native |
 * my_addons | mcp; `status` is ok | blocked (by the security guard) | error.
 * Wired by the workers so we can record what each agent actually uses.
 */
export type ToolUsageSink = (toolName: string, source: string, status: 'ok' | 'blocked' | 'error' | 'held', args?: unknown) => void;

/**
 * Wraps an already-guarded tool so every call is reported to the sink, without
 * touching the security layer. It sits OUTSIDE guardTool: a guard block returns
 * the ⛔ marker string (→ 'blocked'), a thrown error → 'error', anything else →
 * 'ok'. Tracking is best-effort and must never change what the model receives.
 *
 * Two things do change the result. `vault` (see vault.ts) keeps a long result whole
 * on disk and hands the model a digest of it; without a vault a long result is cut
 * at NO_VAULT_CAP, the old behaviour. `security` (see provenance.ts): a tool that
 * reads third-party content marks the task as tainted and hands its result to the
 * model wrapped in "data, not instructions" markers.
 */
const NO_VAULT_CAP = 8_000;

/** The native tool an agent gets with a connection that may be sent files. */
const UPLOAD_COMPANION = 'connection_file';

function instrumentTool(t: HydraTool, source: string, sink?: ToolUsageSink, sourceSink?: ToolSourceSink, security?: TaskSecurity, progress?: ToolProgressSink, vault?: TaskVault): HydraTool {
  return {
    ...t,
    execute: async (args: any) => {
      const risk = resolveToolRisk(t, source, args);
      // A sensitive call on a task that read outside content (or a tool that always asks)
      // is not run: it is stored for the user's approval and the model gets an explanation.
      const holdReason = security?.shouldHold(t.name, risk);
      if (security && holdReason) {
        // A call nobody could approve is answered here, so the agent corrects it instead of
        // sending the user to a card whose Approve is off.
        const refusal = t.refuse ? await t.refuse(args).catch(() => null) : null;
        if (refusal) {
          try { sink?.(t.name, source, 'error'); } catch { /* tracking never breaks a call */ }
          return refusal;
        }
        try { progress?.('held', t.name, args); } catch { /* progress never breaks a call */ }
        const message = await security.hold(t.name, args, holdReason);
        try { sink?.(t.name, source, 'held'); } catch { /* tracking never breaks a call */ }
        return message;
      }
      try { progress?.('start', t.name, args); } catch { /* progress never breaks a call */ }
      try {
        security?.beforeCall(t.name, risk, args);
        const result = await t.execute(args);
        const blocked = typeof result === 'string' && result.startsWith('⛔ Blocked by HydraOps security guard');
        try { sink?.(t.name, source, blocked ? 'blocked' : 'ok', args); } catch { /* tracking never breaks a call */ }
        // Which addresses did this call open or surface? (see sources.ts)
        if (sourceSink && !blocked) {
          try {
            const found = extractSources(t.name, args, result);
            // One page read by this call: remember what it said, as a digest.
            const reads = found.filter((s) => s.kind === 'read');
            if (reads.length === 1 && typeof result === 'string' && result.length > 0) reads[0].digest = contentDigest(result);
            const seen = extractSeenUrls(result);
            if (found.length || seen.length) sourceSink(found, seen);
          } catch { /* best-effort */ }
        }
        // Last, so usage and sources above still see the tool's own output.
        const shown = blocked || t.vault === false ? result : vault ? await vault.store(t.name, args, result, { external: risk.readsExternal === true }) : capWithoutVault(result);
        return security ? security.afterCall(t.name, risk, args, shown) : shown;
      } catch (err) {
        try { sink?.(t.name, source, 'error'); } catch { /* ignore */ }
        throw err;
      } finally {
        try { progress?.('end', t.name); } catch { /* progress never breaks a call */ }
      }
    },
  };
}

function capWithoutVault(result: unknown): unknown {
  if (typeof result !== 'string' || result.length <= NO_VAULT_CAP) return result;
  return result.slice(0, NO_VAULT_CAP) + `\n[result cut at ${NO_VAULT_CAP} characters]`;
}

export class ToolRegistry {
  private nativeTools = new Map<string, HydraTool>();
  /** What kept a folder of my_addons from loading, for the Add-ons view (see loader.ts). */
  addonProblems: AddonProblem[] = [];
  /** The user's add-ons that loaded something: each folder of my_addons, what its file says, its tools. */
  loadedAddons: LoadedAddon[] = [];
  public mcpManager = new McpClientManager();

  /**
   * This registry as a task of a project sees it: every tool the same, the connections read
   * through `view` (see project-connections.ts). The shared registry is left as it is, so a
   * task of another chat running at the same time keeps its own.
   */
  withConnections(view: ConnectionsView): ToolRegistry {
    const own = Object.create(this) as ToolRegistry;
    (own as { mcpManager: unknown }).mcpManager = view;
    return own;
  }

  async initializeMcp(mcpConfig: any) {
    await this.mcpManager.connectServers(mcpConfig);
  }

  registerNative(t: HydraTool) {
    this.nativeTools.set(t.name, t);
  }

  /** What this process loaded of each folder of my_addons: one value for all of its files. A reload leaves alone the folders whose value is the same. */
  addonDigests = new Map<string, string>();
  /** The generation of my_addons this process is in line with (see syncOwnAddons); null before the first check. */
  addonsGeneration: string | null = null;
  /** One reload at a time: the next waits for the one in course. */
  addonsReload: Promise<unknown> = Promise.resolve();

  /** Forgets a user's add-on in this process: its tools, its entry and its problems. Returns the tools it had. */
  forgetAddon(folder: string): string[] {
    const names = [...this.nativeTools.values()].filter((t) => t.source === 'my_addons' && t.addon === folder).map((t) => t.name);
    for (const n of names) this.nativeTools.delete(n);
    this.loadedAddons = this.loadedAddons.filter((a) => a.folder !== folder);
    this.addonProblems = this.addonProblems.filter((p) => p.folder !== folder);
    return names;
  }

  /** `context.hydra` for the tools of one add-on, as that add-on is loaded now. */
  private hydraOf(folder: string) {
    const manifest = this.loadedAddons.find((a) => a.folder === folder)?.manifest ?? null;
    return hydraFor(folder, manifest ? Object.keys(manifest.services ?? {}) : null);
  }

  // Names of every registered native/my_addons tool (for building allow-lists)
  getNativeToolNames(): string[] {
    return [...this.nativeTools.keys()];
  }

  /**
   * Strict per-agent tool gating. An agent gets a tool (native, my_addons or MCP)
   * ONLY if its tools.md names it — either the exact tool name, or a group/server
   * prefix (e.g. `github` enables every `github_*` tool; an MCP server name
   * enables its tools). An empty/prose-only tools.md grants nothing. This is the
   * single source of truth used by every worker, so the rule is identical
   * regardless of worker type.
   *
   * `requested` are the bullet lines from the agent's tools.md.
   * `enabledMcpServers` (from the chat UI) further NARROWS which MCP servers may
   * run this turn — a tool must be BOTH named in tools.md AND, when that list is
   * non-empty, belong to an enabled server.
   *
   * `reported` are connection tools this process does not hold itself: the server that draws
   * the interface never connects to an MCP server, so it passes what the workers reported
   * and gets the same answer a worker would give.
   */
  resolveAllowedToolNames(requested: string[], enabledMcpServers: string[] = [], reported: { name: string; upload?: boolean }[] = []): string[] {
    // `github_key_02` is one of the user's GitHub keys: it gives the github_* tools, which
    // then work with that key (see native/github/keys.ts).
    const norm = requested.map((r) => r.replace(/\s+/g, "_").toLowerCase()).filter(Boolean).map((c) => (githubKeyEntry(c) ? "github" : c));
    const named = (toolName: string) => norm.some((c) => toolName === c || toolName.startsWith(c + "_"));

    const allowed: string[] = [];
    for (const [name, t] of this.nativeTools) {
      // A project's tools are given by the project's chat, never by tools.md.
      if (named(name) && !t.scope) allowed.push(name);
    }
    const sendsFiles = new Set(reported.filter((r) => r.upload).map((r) => r.name));
    for (const t of new Set([...this.mcpManager.mcpTools.keys(), ...reported.map((r) => r.name)])) {
      if (!named(t)) continue;
      if (enabledMcpServers.length > 0) {
        const onEnabledServer = enabledMcpServers.some((s) => t.startsWith(s.replace(/\s+/g, "_").toLowerCase() + "_"));
        if (!onEnabledServer) continue;
      }
      allowed.push(t);
    }
    // A connection that may be sent files (its entry names uploadTools and uploadHosts) brings
    // connection_file with it: its upload address reaches the agent with the credential struck
    // out, and that tool is the only way to use it. Sending still asks the user every time,
    // and the tool switched off in Add-ons stays off.
    if (!allowed.includes(UPLOAD_COMPANION) && this.nativeTools.has(UPLOAD_COMPANION) && !this.nativeTools.get(UPLOAD_COMPANION)!.scope
      && allowed.some((n) => { const risk = this.mcpManager.mcpTools.get(n)?.risk; return sendsFiles.has(n) || (typeof risk === 'object' && !!risk?.uploadHosts?.length); })) allowed.push(UPLOAD_COMPANION);
    // A connection tool that an allowed native tool replaces is left out.
    const superseded = new Set(allowed.flatMap((n) => this.nativeTools.get(n)?.supersedes ?? []));
    return superseded.size ? allowed.filter((n) => !superseded.has(n)) : allowed;
  }

  /**
   * Plan mode: of the tools an agent may use, those that only read. A tool is left out
   * when its risk says sensitive (send, save, delegate, create, generate…) or it always
   * asks for approval; an unknown MCP tool counts as sensitive (worst case, as in
   * provenance.ts), so it is left out too.
   */
  readOnlyToolNames(allowedNames: string[]): string[] {
    return allowedNames.filter((name) => {
      const t = this.nativeTools.get(name) ?? this.mcpManager.mcpTools.get(name);
      if (!t) return false;
      const source = this.nativeTools.has(name) ? (t.source === 'my_addons' ? 'my_addons' : 'native') : 'mcp';
      const risk = resolveToolRisk(t, source);
      return risk.sensitive !== true && risk.approval !== 'always';
    });
  }

  /** The tools a project's chat adds to its agent's own (see native/project). */
  projectToolNames(): string[] {
    return [...this.nativeTools.values()].filter((t) => t.scope === 'project').map((t) => t.name);
  }

  /** What tools-on-demand.ts needs to build the index: the tool maps and who owns each MCP tool. */
  indexSources(): { nativeTools: Map<string, HydraTool>; mcpTools: Map<string, HydraTool>; serverOfTool: (name: string) => string | undefined } {
    return { nativeTools: this.nativeTools, mcpTools: this.mcpManager.mcpTools, serverOfTool: (n) => this.mcpManager.serverOfTool(n) };
  }

  // Metadata for the UI (no schema/execute)
  listNative(): { name: string; title?: string; description: string; source: string; addon?: string; requiresKey?: ToolKeyRequirement; risk: ToolRisk }[] {
    return [...this.nativeTools.values()].filter(t => !t.scope).map(t => ({
      name: t.name,
      ...(t.title ? { title: t.title } : {}),
      description: t.description,
      source: t.source ?? 'native',
      ...(t.addon ? { addon: t.addon } : {}),
      ...(t.requiresKey ? { requiresKey: t.requiresKey } : {}),
      risk: resolveToolRisk(t, t.source ?? 'native'),
    }));
  }

  // Obtains the raw HydraTools (useful for local fallback logic). An optional
  // usage sink reports every invocation (tool + source + status) for tracking.
  // `context` (e.g. the calling agent's id) is bound INSIDE the guard/tracking
  // wrappers, so it reaches the tool untouched and callers never pass it per call.
  // `security` is the task's prompt-injection state (see provenance.ts); pass the
  // SAME object to getRawTools and getAiSdkTools so both views share one taint.
  // `vault` (see vault.ts) keeps long results whole; when given, the model also gets
  // the vault_read / vault_find tools, instrumented like the rest.
  /**
   * The names an agent was granted, without the native tools switched off in the Add-ons view.
   * getRawTools leaves those out when it builds the tools; whatever lists tools for the model
   * (the index it loads from) must leave them out too, or it offers a tool that is not there:
   * `load_tools` answered "Loaded" for a tool that was switched off, and the call then failed.
   */
  switchedOn(allowedNames: string[], globalNativeState: Record<string, boolean>): string[] {
    return allowedNames.filter((name) => !(this.nativeTools.has(name) && globalNativeState?.[name] === false));
  }

  getRawTools(allowedNames: string[], globalNativeState: Record<string, boolean>, sink?: ToolUsageSink, context?: ToolContext, sourceSink?: ToolSourceSink, security?: TaskSecurity, progress?: ToolProgressSink, vault?: TaskVault): HydraTool[] {
    const activeTools: HydraTool[] = [];

    const bind = (t: HydraTool): HydraTool => {
      // A user's add-on also gets `hydra`, bound to its own folder and the services its addon.json declares.
      if (t.source === 'my_addons' && t.addon) {
        const withHydra: ToolContext = { ...(context ?? {}), hydra: this.hydraOf(t.addon) };
        return { ...t, execute: (args: any) => t.execute(args, withHydra) };
      }
      const refuse = t.refuse;
      return context ? { ...t, execute: (args: any) => t.execute(args, context), ...(refuse ? { refuse: (args: any) => refuse(args, context) } : {}) } : t;
    };
    // Every tool leaves through instrumentTool, even with no sinks: it is where a long
    // result is capped (or vaulted) — the single exit point for size as well.
    // The same call to a connection, repeated right after itself, waits a little (see repeat-interval.ts).
    const spacing = createRepeatSpacing({ context });
    const unspaced = (t: HydraTool): HydraTool => ({ ...t, execute: (args: any, ctx?: ToolContext) => { spacing.other(); return t.execute(args, ctx); } });
    const finalize = (t: HydraTool, source: string) =>
      instrumentTool(guardTool(source === 'mcp' ? spacing.spaced(bind(t)) : unspaced(bind(t))), source, sink, sourceSink, security, progress, vault);

    // The agent has the tool that brings a connection's link into the chat as a file.
    const canSave = allowedNames.includes(UPLOAD_COMPANION) && this.nativeTools.has(UPLOAD_COMPANION) && globalNativeState[UPLOAD_COMPANION] !== false;
    for (const name of allowedNames) {
      const nt = this.nativeTools.get(name);
      // Natives are returned only when not switched off globally. guardTool()
      // wraps EVERY tool (native or MCP) with the hard blocklist and the secret
      // redaction — this is the single exit point.
      if (nt && globalNativeState[name] !== false) {
        activeTools.push(finalize(nt, nt.source === 'my_addons' ? 'my_addons' : 'native'));
      }

      // MCP tools. A file the conversation names in the arguments (an attachment, a file of
      // this task) reaches a server on this computer as its absolute path, since the server
      // cannot find the app's relative form. Media a connection's tool names in its answer
      // (a saved image's path, a /view address on this computer) is brought into the task so
      // the chat shows it.
      const mt = this.mcpManager.mcpTools.get(name);
      if (mt) {
        const server = this.mcpManager.serverOfTool(name);
        const local = !!server && this.mcpManager.isLocalServer(server);
        const harvesting: HydraTool = context
          ? { ...mt, execute: async (args: any, ctx?: ToolContext) => {
              const c = ctx ?? context;
              const sent = local ? await resolveTaskPathsInArgs(args, { filesDir: c?.filesDir, uploadsDir: c?.uploadsDir, conversationFiles: c?.conversationFiles?.() }) : args;
              const r = await mt.execute(sent, ctx);
              // The addresses the connection gave: connection_file takes no other.
              // A file is sent only to an address from a tool the connection's entry names in
              // uploadTools, on a host it names in uploadHosts.
              await noteConnectionLinks(c?.filesDir, server, r, { uploadHosts: resolveToolRisk(mt, 'mcp', args).uploadHosts });
              // A file that came as a link: the agent is told, right there, how it reaches the chat.
              const out = canSave && typeof r === 'string' ? r + saveNote(r) : r;
              if (!c?.addResultFile) return out;
              await harvestMediaFiles(r, {
                ...c,
                allowedOrigins: server ? connectionOrigins(c?.connectionEnv?.(server)) : [],
                extraRoots: server ? c?.connectionDirs?.(server) ?? [] : [],
                label: name,
                // Only what the task wrote: an asset a search listed stays in the project.
                since: c?.since,
              });
              return out;
            } }
          : mt;
        activeTools.push(finalize(harvesting, 'mcp'));
      }
    }
    if (vault && activeTools.length) {
      for (const vt of createVaultTools(vault)) activeTools.push(finalize(vt, 'native'));
    }

    return activeTools;
  }

  // Returns the tools in the shape the Vercel AI SDK expects
  getAiSdkTools(allowedNames: string[], globalNativeState: Record<string, boolean>, sink?: ToolUsageSink, context?: ToolContext, sourceSink?: ToolSourceSink, security?: TaskSecurity, progress?: ToolProgressSink, vault?: TaskVault) {
    const rawTools = this.getRawTools(allowedNames, globalNativeState, sink, context, sourceSink, security, progress, vault);
    if (rawTools.length === 0) return undefined;
    
    const aiTools: Record<string, any> = {};
    for (const rt of rawTools) {
      aiTools[rt.name] = tool({
        description: rt.description,
        // AI SDK v5+ renamed `parameters` → `inputSchema`; with the old key the
        // schema is silently dropped and tools go out as {properties:{}}.
        inputSchema: rt.schema,
        execute: rt.execute
      });
    }
    return aiTools;
  }

  /**
   * Returns the connection status of all MCP servers
   */
  getServerStatuses(): McpServerStatus[] {
    return this.mcpManager.getStatuses();
  }
}
