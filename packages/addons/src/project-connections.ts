/**
 * project-connections.ts — a connection that follows the project of the chat.
 *
 * A connection that drives the project open in a program (Unity's editor) is started with
 * that project's folder in one of its variables. The variable is the user's and there is one
 * of it, so an agent working in the chat of another project talked to the wrong editor, or to
 * none. Here the chat's project decides: when its folder is a project of the kind the
 * connection drives (the entry's `projectFolder` names the variable and the file that tells
 * such a folder), the connection is started for that folder, apart from the one the rest of
 * the app uses and from the ones of other projects, and a task of that chat gets its tools
 * from there. Two projects with their two editors open work at the same time.
 *
 * Nothing else changes for such a connection: the same entry, the same classification of
 * its tools, the same names. A chat that is not a project's, and a project whose folder is
 * not of that kind, use the connection as the user configured it.
 */
import path from "node:path";
import { stat } from "node:fs/promises";
import type { HydraTool } from "./types.js";
import { McpClientManager, type McpServerStatus } from "./mcp.js";
import { projectFolderOf } from "./presets.js";

/** What the registry reads of the connections: the one manager, or a project's view of it. */
export interface ConnectionsView {
  mcpTools: Map<string, HydraTool>;
  serverOfTool(toolName: string): string | undefined;
  isLocalServer(serverName: string): boolean;
  getStatuses(): McpServerStatus[];
}

export interface ProjectConfig {
  /** The whole config as a task of the project sees it: the following entries carry the project's folder. */
  effective: string;
  /** Only the entries that follow this project, to start them apart. */
  scoped: string;
  /** Their names, as the config has them. */
  servers: string[];
}

/**
 * Of the connections in `configStr`, the ones that follow `folder`: switched on, with a
 * project-folder rule, and whose marker file is in the folder's root. Each gets the folder
 * as the value of its variable.
 */
export async function projectConfigOf(configStr: string, folder: string): Promise<ProjectConfig> {
  let parsed: any;
  try { parsed = JSON.parse(configStr); } catch { parsed = null; }
  const all: Record<string, any> = parsed?.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : {};
  const scoped: Record<string, any> = {};
  const effective: Record<string, any> = {};
  for (const [name, entry] of Object.entries(all)) {
    effective[name] = entry;
    const rule = entry?.switch === "off" ? null : projectFolderOf(entry);
    if (!rule || !folder) continue;
    const isOne = await stat(path.join(folder, ...rule.marker.split("/"))).then((s) => s.isFile(), () => false);
    if (!isOne) continue;
    const own = { ...entry, env: { ...entry.env, [rule.env]: folder } };
    scoped[name] = own; effective[name] = own;
  }
  const servers = Object.keys(scoped);
  return {
    effective: servers.length ? JSON.stringify({ ...parsed, mcpServers: effective }) : configStr,
    scoped: JSON.stringify({ mcpServers: scoped }),
    servers,
  };
}

/**
 * The connections as a task of a project sees them: the tools of the servers that follow
 * the project come from the project's own manager, and never from the shared one, even when
 * the project's has none yet (its editor is closed): the shared one's would act on whatever
 * other project the user's variable names. Read once, when the task starts. `used` is told
 * of every call to one of the project's own, before and after it.
 */
export function overlayConnections(base: ConnectionsView, own: ConnectionsView, servers: string[], used: () => void = () => {}): ConnectionsView {
  const follows = new Set(servers);
  const mcpTools = new Map<string, HydraTool>();
  const serverOf = new Map<string, string>();
  for (const [name, t] of base.mcpTools) {
    const server = base.serverOfTool(name);
    if (server !== undefined && follows.has(server)) continue;
    mcpTools.set(name, t); if (server !== undefined) serverOf.set(name, server);
  }
  for (const [name, t] of own.mcpTools) {
    const server = own.serverOfTool(name);
    if (server === undefined || !follows.has(server)) continue;
    mcpTools.set(name, { ...t, execute: async (args: any, ctx?: any) => { used(); try { return await t.execute(args, ctx); } finally { used(); } } });
    serverOf.set(name, server);
  }
  return {
    mcpTools,
    serverOfTool: (n) => serverOf.get(n),
    isLocalServer: (s) => (follows.has(s) ? own.isLocalServer(s) : base.isLocalServer(s)),
    getStatuses: () => [...base.getStatuses().filter((s) => !follows.has(s.name)), ...own.getStatuses().filter((s) => follows.has(s.name))],
  };
}

/** The connections of `configStr` that follow some project: switched on, with a project-folder rule. */
export function followingServers(configStr: string): string[] {
  let parsed: any;
  try { parsed = JSON.parse(configStr); } catch { return []; }
  const all: Record<string, any> = parsed?.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : {};
  return Object.entries(all).filter(([, entry]) => entry?.switch !== "off" && projectFolderOf(entry)).map(([name]) => name);
}

/**
 * The connections of a project's chat when it could not be told which folder they are for
 * (the project did not load, its own connections could not be prepared): every connection
 * that follows a project is left out. The shared one works on the folder of the user's
 * variable, which may be another project: a task or an approved call of this chat must not
 * reach it by default.
 */
export function withoutFollowing(base: ConnectionsView, configStr: string): ConnectionsView {
  const none: ConnectionsView = { mcpTools: new Map(), serverOfTool: () => undefined, isLocalServer: () => true, getStatuses: () => [] };
  return overlayConnections(base, none, followingServers(configStr));
}

/** How long a project's connections stay up with no task of that project using them. */
export const PROJECT_CONNECTIONS_IDLE_MS = 20 * 60_000;

/** The managers of the connections that follow a project, one per project. */
export class ProjectConnections {
  constructor(private readonly opts: { idleMs?: number; create?: () => McpClientManager } = {}) {}

  private managers = new Map<string, { manager: McpClientManager; usedAt: number }>();

  /**
   * Before a task of `project`: its connections brought in line with the config (started,
   * restarted when the folder or the entry changed, a closed program looked for again) and
   * what the task works with. Null when no connection follows this project: the task uses
   * the connections as they are, and whatever this project had started is closed. `used`
   * says the task is still working with them: they close after a while without it.
   */
  async for(project: { id: string; folder: string }, configStr: string, waitMs = 15_000): Promise<{ manager: McpClientManager; config: ProjectConfig; used: () => void } | null> {
    const config = await projectConfigOf(configStr, project.folder);
    if (!config.servers.length) { await this.close(project.id); return null; }
    let held = this.managers.get(project.id);
    if (!held) { held = { manager: this.opts.create?.() ?? new McpClientManager(), usedAt: Date.now() }; this.managers.set(project.id, held); }
    const mine = held;
    mine.usedAt = Date.now();
    await mine.manager.ensure(config.scoped, waitMs);
    mine.usedAt = Date.now();
    return { manager: mine.manager, config, used: () => { mine.usedAt = Date.now(); } };
  }

  /** Closes the connections of the projects that no task has started with or called for a while. Called on the worker's heartbeat. */
  async sweep(now = Date.now()): Promise<string[]> {
    const idle = this.opts.idleMs ?? PROJECT_CONNECTIONS_IDLE_MS;
    const closed: string[] = [];
    for (const [id, held] of [...this.managers]) {
      if (now - held.usedAt < idle) continue;
      await this.close(id); closed.push(id);
    }
    return closed;
  }

  /** The state of each project's connections, by project. */
  statuses(): { projectId: string; servers: McpServerStatus[] }[] {
    return [...this.managers].map(([projectId, held]) => ({ projectId, servers: held.manager.getStatuses() }));
  }

  async close(projectId: string): Promise<void> {
    const held = this.managers.get(projectId);
    if (!held) return;
    this.managers.delete(projectId);
    await held.manager.closeAll().catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.managers.keys()].map((id) => this.close(id)));
  }
}

/** What an agent is told in a project's chat about the connections that follow the project. */
export function projectConnectionsNote(servers: string[], folder: string): string {
  if (!servers.length) return "";
  const names = servers.join(", ");
  return `\n\n[PROJECT CONNECTIONS] In this chat ${servers.length === 1 ? `the connection ${names} works` : `the connections ${names} work`} on this project: the program open on the user's folder (${folder}). `
    + `What ${servers.length === 1 ? "its" : "their"} tools do happens there at once, in the user's own folder, not in your copy, and it does not wait to be accepted. `
    + `What you write with the project's tools stays in your copy until the user accepts it, so that program does not see it before then: say so when the work needs both. `
    + `If the connection shows no tools, the program is not open on this project: ask the user to open it.`;
}
