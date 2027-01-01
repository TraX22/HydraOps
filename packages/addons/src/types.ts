import { z } from "zod";
import type { ReportedFile } from "./result-files.js";
import type { ConversationFile } from "./conversation-files.js";
import type { ToolRisk } from "./provenance.js";
import type { HydraApi } from "./hydra.js";

// An add-on that needs an API key declares it here. The UI (Addons section)
// renders a field to enter it; the real key lives in the key store and travels
// through the key-proxy — the worker never sees it. `configField` is the key of
// the POST /config contract (e.g. 'braveKey'); `keyName` is the keystore ENV
// (e.g. 'BRAVE_API_KEY').
export interface ToolKeyRequirement {
  configField: string;
  keyName: string;
  label: string;
  helpUrl?: string;
}

// One past-task match handed back by the worker-bound episodic search (see the
// `recall` native tool). Mirrors RecallHit in @hydraops/db without importing it,
// so this package stays independent of the database.
export interface PastTaskHit {
  taskId: string;
  date: string; // YYYY-MM-DD
  prompt: string;
  excerpt: string;
  // That past task had read outside content: its text is third-party-influenced.
  tainted?: boolean;
}

// Per-task context a worker binds to the tools it hands the model. The model
// never fills these values — they identify WHO is running, so a tool like
// `remember` can act on the calling agent without trusting model input.
/** The project a task's chat belongs to, as its tools need it (see native/project). */
export interface ProjectRef {
  id: string;
  name: string;
  /** The agents' branch in each repository is `hydraops/<slug>`. */
  slug: string;
  /** The user's folder. The agents never write in it, except the project's two own files. */
  folder: string;
  /** The secrets files of that folder the user chose to give a server of the project (see native/project/servers.ts). */
  serverSecrets?: string[];
  /** Who the project's commits are made as, when the user chose it (see native/project: setRepoAuthor). */
  commitAuthor?: { name: string; email: string };
}

export interface ToolContext {
  agentId?: string;
  // The project whose chat this task runs in. The worker binds it; the model never names
  // one, so a project's tools can only ever reach that project.
  project?: ProjectRef;
  // Full-text search over THIS agent's completed tasks. The worker binds the
  // agent identity into the closure, so the model only ever supplies keywords.
  searchPastTasks?: (query: string, limit?: number) => PastTaskHit[] | Promise<PastTaskHit[]>;
  // Prompt-injection defense (see provenance.ts). `external` marks the task as having
  // read third-party text that arrived by another road than a tool result, and returns
  // that text wrapped as data; `taintOrigins` tells a tool (delegate_task) where the
  // task's outside content came from, so it can pass the taint on.
  external?: (toolName: string, ref: string | undefined, content: string) => string;
  taintOrigins?: () => { tool: string; ref?: string }[];
  // Aborted when the user cancels the task: a tool that waits stops waiting.
  signal?: AbortSignal;
  // A tool that is waiting for a job to finish says how far it is, for the chat's working row.
  waiting?: (toolName: string, status: string) => void;
  // This task's own folder (storage/results/<task>): where a tool leaves a file the agent
  // will hand to another tool or to the user.
  filesDir?: string;
  // Where the files the user attached are stored (storage/uploads): a tool resolves an
  // attachment the conversation names, the model never needs the folder itself.
  uploadsDir?: string;
  // The folders of this task and of the tasks it continues: where the addresses their
  // connections' tools gave are recorded (see connection-links.ts).
  linkDirs?: string[];
  // The environment a connection (an MCP server entry) is configured with, by the server's
  // name: a native tool that works next to a connection reads the same address the user
  // set there instead of asking for it twice.
  connectionEnv?: (serverName: string) => Record<string, string>;
  // The folders a connection is configured with (the absolute paths in its arguments and
  // env, a Unity project for instance): media its tools leave there is brought into the task.
  connectionDirs?: (serverName: string) => string[];
  // A file this tool left for the user in the task's folder (see result-files.ts): the
  // worker stores it with the task's result and the chat shows it next to the answer.
  addResultFile?: (file: ReportedFile) => void;
  // A result with a shape (a table, a list, a chart; see result-views.ts) shown to the user
  // under the agent's answer. Throws with the reason when the view does not fit.
  addResultView?: (view: unknown) => void;
  // The files the conversation's recent replies left (see conversation-files.ts): a tool
  // that takes a file accepts them by the path the chat shows, read-only.
  conversationFiles?: () => ConversationFile[];
  // When this task started (ms since the epoch). A file in a connection's folder that is
  // older than this is the project's own asset, not something the task made, and stays
  // where it is (see harvest-files.ts).
  since?: number;
  // Set when the tool is being run because the user approved a held call: that call's id.
  // A tool whose work is finished by the API (create_addon) gives it, and the API takes what
  // to do from the approved call itself, never from what the tool sends.
  approvedActionId?: string;
  // For the tools of a user's add-on: what HydraOps offers its code (see hydra.ts).
  // `hydra.fetch` calls a service the add-on's addon.json declares, with its key put in by
  // the key-proxy. Bound to the add-on the tool came from.
  hydra?: HydraApi;
}

export interface HydraTool {
  name: string;
  // Display name for the UI (e.g. "Web Search"); `name` stays the technical id
  // the gate, tools.md and the model use. Falls back to `name` when absent.
  title?: string;
  description: string;
  schema: z.ZodTypeAny;
  execute: (args: any, context?: ToolContext) => Promise<any>;
  source?: 'native' | 'my_addons';
  // The folder of my_addons a user's tool came from: its add-on (see addon-manifest.ts).
  addon?: string;
  requiresKey?: ToolKeyRequirement;
  // What the tool can do, for the prompt-injection defense (see provenance.ts).
  // A user add-on that declares nothing is treated as the worst case.
  // A function when it depends on the arguments (e.g. GET vs POST).
  risk?: ToolRisk | ((args: any) => ToolRisk);
  // Connection tools this native tool replaces (full names, e.g. "comfyui_download_model"):
  // an agent allowed both gets only this one, so it does not try the other first.
  supersedes?: string[];
  // False for a tool whose result is instructions the model must get whole (an installed
  // skill): it is neither digested into the task vault nor cut. The tool caps itself.
  vault?: false;
  // 'project': the tool exists only in a project's chat. No tools.md grants it and the
  // lists of tools the user picks from leave it out; the worker adds it there.
  scope?: 'project';
  // The part of the arguments the security guard reads (default: all of them). A tool that
  // writes a file's content gives its paths only: text that names ".env" or shows a command
  // is not a path being opened nor a command being run.
  guardedArgs?: (args: any) => unknown;
  // For a call that would be held for the user's approval: what is wrong with it, when it
  // could never be approved (a recipe that does not parse). The model gets that text and no
  // card is shown; null lets the call be held as usual. It must not change anything. It gets
  // the task's context as `execute` does (a project's tool asks about its own project).
  refuse?: (args: any, ctx?: ToolContext) => Promise<string | null>;
}
