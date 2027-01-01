import { Injectable } from '@angular/core';
import { HttpClient, HttpEventType, HttpParams } from '@angular/common/http';
import { Observable, Subject, filter, map, shareReplay, tap } from 'rxjs';
import { environment } from '../../environments/environment';

export interface Agent {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'working' | 'idle';
  avatarUrl?: string;
  unreadCount?: number;
  workerType?: string;
  llmModel?: string;
  /** The model that writes this agent's answers, as its worker picks it ("Tipo", the agent's model or the default). */
  textModel?: string;
}

/** The id of "the model in use in LM Studio": what an agent on LM Studio has as its model. */
export const LMSTUDIO_MODEL_ID = 'lmstudio-model';

export interface LmStudioModel {
  key: string;
  name: string;
  sizeBytes: number | null;
  maxContext: number | null;
  vision: boolean;
  /** False when LM Studio says the model was not trained to call tools. */
  toolUse: boolean;
  loaded: boolean;
  /** The context it is loaded with, in tokens; null when it is not in memory. */
  context: number | null;
}

export interface LmStudioState {
  configured: boolean;
  reachable: boolean;
  /** Why it is not reachable: unreachable | unauthorized | failed. */
  error?: string;
  /** The key of the model every agent on LM Studio uses. */
  active: string;
  /** The context models are loaded with, in tokens; null = LM Studio decides. */
  context: number | null;
  /** The key of the model being loaded right now, if any. */
  switching: string | null;
  models: LmStudioModel[];
}

// The shared calendar: one entry as the API returns it (dates in the entry's own zone).
export interface CalendarEntry {
  id: string;
  owner: string;
  kind: 'note' | 'action';
  title: string;
  notes: string | null;
  at: string;
  timezone: string;
  date: string;
  time: string | null;
  repeat: 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  repeatUntil: string | null;
  occurrencesLeft: number | null;
  agentId: string | null;
  prompt: string | null;
  /** An action that is one approved tool call (a post scheduled with x_post publish_at), run as-is when due. */
  call?: { toolName: string; args: Record<string, unknown> } | null;
  /** What that call answered the last time it ran (the post's link, or the failure). */
  lastResult?: string | null;
  attachments: { name: string; path: string; mime: string; size: number }[];
  status: 'scheduled' | 'done' | 'missed' | 'cancelled';
  approvedAt: string | null;
  createdByTask: string | null;
  origins?: { tool: string; ref?: string }[] | null;
  lastRunAt: string | null;
  lastTaskId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface CalendarEntryInput {
  kind: 'note' | 'action';
  title: string;
  date: string;
  time: string | null;
  timezone?: string;
  notes?: string | null;
  repeat?: CalendarEntry['repeat'];
  repeatUntil?: string | null;
  agentId?: string | null;
  prompt?: string | null;
}

// One Shot mini-app: a drawn flow diagram sent to the backend for compilation.
export interface PromptGraph {
  nodes: { id: string; text: string }[];
  edges: { source: string; target: string }[];
}

export interface ChatAttachment {
  name: string;
  mime: string;
  size?: number;
  path: string;  // repo-relative, goes into the [ATTACHMENTS] block
  url: string;   // absolute URL for thumbnails / opening in browser
}

export interface UserProfile {
  name: string;
  email: string;
  occupation: string;
  tools: string;
  interests: string;
  notes: string;
  avatarUrl?: string | null;
}

export interface Task {
  id: string;
  prompt: string;
  channel: string;
  status: 'pending' | 'assigned' | 'in_progress' | 'completed' | 'failed' | 'cancelled';
  assignedAgent?: string;
  resultRef?: string;
  resultMeta?: Record<string, unknown>;
  isRead?: boolean;
  createdAt: string;
  completedAt?: string;
}

/** A file a task produced for the user (stored with the task's result; see result-files.ts in @hydraops/addons). */
export interface ResultFile {
  /** Relative to the storage folder: what storageUrl() takes. */
  path: string;
  name: string;
  kind: 'model' | 'image' | 'video' | 'audio' | 'file';
  size: number;
  triangles?: number;
}

export interface ChatMessage {
  id: string;
  // 'system' = a local note from the command layer (never stored, never sent to an LLM)
  role: 'user' | 'assistant' | 'system';
  content: string;
  // system notes only: how to style them ('echo' = the command line itself)
  kind?: 'echo' | 'info' | 'ok' | 'error';
  /** A command's card (/exit, /restart): rendered instead of the text. */
  card?: PowerCard;
  agentId?: string;
  agentName?: string;
  avatarUrl?: string;
  timestamp: string;
  taskId?: string;
  /** The calendar action that started this task when its time came. */
  fromCalendar?: { id: string; title: string };
  isTyping?: boolean;
  /** The user stopped this task: shown as a quiet note instead of a reply. */
  cancelled?: boolean;
  resultMeta?: Record<string, unknown>;
  /** Sensitive calls this reply wanted to make after reading outside content (held for approval). */
  pendingActions?: HeldAction[];
  /** While the agent works: its steps so far (thinking, a tool and what it works on, a held call). */
  progress?: TaskProgress;
  /** /plan: the plan this reply proposed, with its state. */
  plan?: Plan;
  /** This task carries out that approved plan (the user message is the approved plan). */
  planOf?: string;
  /** This user turn is the outcome of approvals on another task; the agent continues from it. */
  continuationOf?: string;
}

// ── /plan (see @hydraops/addons plan.ts) ──
export interface PlanStep {
  title: string;
  detail?: string;
  tools?: string[];
  agent?: string;
  change?: 'added' | 'changed' | 'removed';
}

export interface Plan {
  version: number;
  status: 'pending' | 'approved' | 'discarded' | 'superseded';
  goal: string;
  steps: PlanStep[];
  questions: string[];
  implications?: string;
  request: string;
  parentTaskId?: string;
  executionTaskId?: string;
  approvedText?: string;
  decidedAt?: string;
}

export interface ProgressStep {
  kind: 'thinking' | 'tool' | 'held' | 'wait';
  tool?: string;
  ref?: string;
  at: string;
}

export interface TaskProgress {
  startedAt: string;
  steps: ProgressStep[];
  /** Long tool results kept whole for this task (the "vault"). */
  vault?: { docs: number; chars: number; notes?: number; compactions?: number };
}

// One line of the prompt-injection log (GET /api/security/events).
export interface SecurityEvent {
  id: number;
  agentId: string;
  taskId: string | null;
  type: 'tainted' | 'sensitive_after_taint' | 'held';
  toolName: string;
  detail: string;
  createdAt: string;
}

// A sensitive tool call held for the user's decision (see the Security page of the manual).
export interface HeldAction {
  id: string;
  taskId: string;
  agentId: string;
  toolName: string;
  args: Record<string, unknown>;
  origins: { tool: string; ref?: string }[];
  status: 'pending' | 'approved' | 'executed' | 'failed' | 'rejected' | 'expired';
  /** 'task': approved for the rest of the task (the same tool no longer asks in its continuations). */
  scope?: 'call' | 'task';
  result: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  /** What Google asks before an approved call runs (a message to someone else, archiving, the bin): its words and its options. The call waits for the answer. */
  question?: { title: string; options: { value: string; label: string }[]; items: { id?: string; message: string }[]; /** How many of the call's messages are done already: Google did not ask about them. */ done: number };
  /** For a command waiting in a project: the files the agent changed there and the user has not accepted (the command runs that code). */
  context?: { changedFiles: string[]; changedTotal: number; /** The package tools the command is likely to download and install through. */ downloads?: string[]; /** For a server: the user's secrets files that would be copied in for it. */ secrets?: string[] };
}

// ── Commands (the chat's "/verbs", executed by the API) ──
export interface CommandSpec {
  name: string;
  aliases?: string[];
  usage?: string;
  description: string;
  uiOnly?: boolean;
}

export type CommandAction =
  | { type: 'open_tab'; agentId: string }
  | { type: 'main' }
  | { type: 'close_tab' }
  | { type: 'open_oneshot' }
  | { type: 'open_threed' }
  | { type: 'open_whatsnew' }
  | { type: 'open_plugins' }
  | { type: 'navigate'; path: string; query?: Record<string, string> }
  | { type: 'open_cron_form'; prefill: { name: string; prompt: string; cronExpression: string; assignedAgent: string } }
  | { type: 'set_lang'; lang: string }
  | { type: 'set_theme'; theme: string }
  | { type: 'await_task'; taskId: string; agentId: string };

export interface CommandResult {
  text: string;
  kind?: 'info' | 'ok' | 'error';
  action?: CommandAction;
  /** /exit and /restart: the confirmation card the chat renders instead of the plain text. */
  card?: PowerCard;
}

export interface PowerCard {
  kind: 'power';
  action: 'shutdown' | 'restart';
  state: 'pending' | 'confirmed' | 'cancelled' | 'expired';
  mode: 'desktop' | 'server' | 'none';
  running: number;
  scheduled: number;
  expiresAt: string;
}

// ── What's new ──
export interface ReleaseNotes {
  version: string;
  notes: string; // markdown, English
}

// ── 3D plugin ──
export interface ThreeDScene {
  id: string;
  name: string;
  prompt: string;
  code: string;
  model: string;
  style?: string;
  history: { prompt: string; code: string; at: string; fixed?: number }[];
  thumb?: string; // PNG data URL (write only)
  createdAt?: string;
  updatedAt?: string;
}

export interface ThreeDSceneSummary {
  id: string;
  name: string;
  model: string;
  updatedAt: string;
  thumb: boolean;
}

export interface CronJob {
  id: string;
  name: string;
  prompt: string;
  cronExpression: string;
  assignedAgent: string | null;
  status: 'active' | 'paused';
  lastRunAt?: string;
  createdAt: string;
}

export interface Worker {
  id: string;
  name: string;
  type: string;
  status: 'online' | 'offline';
}

export interface McpConfig {
  mcpServers: Record<string, { switch: 'on' | 'off'; command?: string; args?: string[]; cwd?: string }>;
}

export interface ToolKeyRequirement {
  configField: string;
  keyName: string;
  label: string;
  helpUrl?: string;
}

export interface NativeAddon {
  name: string;
  // Display name (e.g. "Web Search"); `name` remains the technical id used in
  // tools.md and by the gate. Cards fall back to `name` when absent.
  title?: string;
  description: string;
  enabled: boolean;
  source?: 'native' | 'my_addons';
  /** The folder of my_addons a user's tool came from. */
  addon?: string;
  requiresKey?: ToolKeyRequirement;
  keyConfigured?: boolean;
}

/** A service an add-on's code calls with a key, as its addon.json declares it. */
export interface AddonServiceDecl {
  url: string;
  /** The user runs it at an address of their own; `url` is where it usually is. */
  userUrl?: boolean;
  label?: string;
  headers: Record<string, string>;
  secrets: { name: string; label?: string; helpUrl?: string; optional?: boolean }[];
}

/** The same service on an installed add-on's card: where it is now and whether each key is stored. */
export interface AddonServiceStatus {
  name: string;
  label?: string;
  url: string;
  userUrl?: boolean;
  defaultUrl?: string;
  headers: string[];
  secrets: ConnectionSecret[];
}
export interface AddonServiceChange { name: string; url?: string; was?: string; change: 'new' | 'changed' | 'same' | 'removed' }

/** One of the user's add-ons: a folder of my_addons, what its addon.json says, its tools, who uses it. */
export interface AddonPackage {
  folder: string;
  /** A page of its own, opened from its card. Absent when it has none. */
  page?: { title: string };
  /** Null for an add-on copied in by hand, without an addon.json. */
  manifest: { name: string; title: string; version: string; description: string; author: string; license: string; homepage?: string } | null;
  tools: { name: string; description: string; class?: McpToolClass; enabled: boolean }[];
  agents: string[];
  /** The services its code calls with a key. Absent when it has none. */
  services?: AddonServiceStatus[];
  /** What it asks its user for, as a form on its card. Absent when it asks nothing. */
  settings?: AddonSettingStatus[];
  /** Required settings that have no value yet. */
  settingsMissing?: string[];
  /** Buttons on its card, each running one of its tools. Absent when it has none. */
  actions?: AddonActionButton[];
  /** On as a whole: its tools, its connection and its skills. */
  on?: boolean;
  /** The connection (an MCP server) it brings, by the name it has among the connections. */
  connection?: { title: string; toolsMd: string };
  /** The skills it brings. */
  skills?: string[];
  /** What of it could not be put in its place: a name something else has, or a skill that cannot be used. */
  bundleProblems?: { kind: 'connection_taken' | 'skill_taken' | 'skill_invalid'; name: string; detail?: string }[];
  /** Installed by HydraOps (from the catalog), and the version written on disk. Absent for one copied in by hand. */
  install?: { source: 'catalog' | 'github' | 'agent'; version: string; agentId?: string; origin?: GitHubAddonOrigin; url?: string };
  /** Installed or updated since HydraOps started: what is on disk loads at the next start. */
  restart?: 'install' | 'update';
}

/** One field of an add-on's settings form: what its addon.json declares, and the value in force now. */
export interface AddonSettingStatus {
  name: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'folder';
  label?: string;
  help?: string;
  default?: string | number | boolean;
  required?: boolean;
  options?: string[];
  min?: number;
  max?: number;
  /** The user's value, or the default, or null. */
  value: string | number | boolean | null;
  /** The user gave this value (it is not the default). */
  given: boolean;
}
/** A button on an add-on's card: the tool it runs and that tool's class (one that acts asks first). */
export interface AddonActionButton { name: string; label: string; tool: string; class?: McpToolClass; help?: string; confirm?: string }
/** What a button's tool returned. */
export interface AddonActionResult { ok: boolean; text: string; files: ResultFile[]; seconds: number }

/** Where an add-on from GitHub came from: the repository, the ref it follows, the commit installed and its folder. */
export interface GitHubAddonOrigin { repo: string; ref: string; commit: string; path: string }

/** One add-on folder found in a repository. `manifest` is null when its addon.json cannot be used; `problem` says why. */
export interface GitHubAddonRow {
  path: string;
  manifest: AddonPreview['manifest'] | null;
  problem?: string;
  fileCount: number;
  bytes: number;
  /** The folder's own address: what the preview and the install are asked with. */
  url: string;
  state?: CatalogAddon['state'];
  installedVersion?: string;
}

/** What a GitHub address holds: the repository, the commit its ref points at now, and its add-ons. */
export interface GitHubAddonRepo {
  owner: string; repo: string; ref: string; commit: string; description: string; stars: number; license: string | null; path: string;
  addons: GitHubAddonRow[];
  truncated: boolean;
}

/** An add-on of the catalog, and what installing it would do on this computer. */
export interface CatalogAddon {
  name: string; title: string; description: string; version: string; author: string; license: string;
  tools: Record<string, McpToolClass>;
  fileCount: number;
  state: 'install' | 'installed' | 'update' | 'taken';
  installedVersion?: string;
}

export interface AddonImportFinding { file: string; kind: 'package' | 'outside' | 'dynamic' | 'syntax'; detail: string }
export interface AddonToolChange { name: string; class?: McpToolClass; was?: McpToolClass; change: 'new' | 'changed' | 'same' | 'removed' }

/** What a catalog add-on would write, read before installing or updating it. */
export interface AddonPreview {
  manifest: { name: string; title: string; version: string; description: string; author: string; license: string; homepage?: string; tools: Record<string, McpToolClass>; services?: Record<string, AddonServiceDecl>; connection?: { title: string; toolRisk: Record<string, McpToolClass>; secrets?: { name: string; label?: string }[]; requires: { launcher: string; notes: string[] } }; skills?: string[] };
  /** What it brings besides its tools: how its connection starts and whether that name is free here, and each skill with what reading its text finds. */
  bundle?: {
    connection?: { title: string; commandLine: string; launcher: string; launcherFound: boolean; taken: boolean };
    skills: { name: string; files: number; findings: { kind: string; file: string; detail?: string }[]; taken: boolean }[];
  };
  files: { path: string; content: string }[];
  findings: AddonImportFinding[];
  /** Names exactly these files: the install gives it back, so what is written is what was shown. */
  digest: string;
  /** The code imports something an add-on cannot have: it cannot be installed. */
  blocked: boolean;
  /** Tool names something else on this computer already has. */
  taken: string[];
  state: CatalogAddon['state'];
  installed?: { version: string; edited: string[]; commit?: string };
  /** For one read from GitHub: where it comes from, the repository's license, and the files of the folder that are not installed. */
  origin?: GitHubAddonOrigin;
  license?: string | null;
  skipped?: { path: string; reason: 'not-allowed' | 'too-large' }[];
  url?: string;
  changes?: { from: string; to: string; tools: AddonToolChange[]; services?: AddonServiceChange[]; connection?: { title: string; change: 'new' | 'changed' | 'same' | 'removed' }; skills?: { name: string; change: 'new' | 'same' | 'removed' }[]; files: { path: string; change: 'new' | 'changed' | 'removed' }[]; widens: boolean };
}

/** A folder of my_addons that did not load, or a tool of it that did not, and why. */
export interface AddonProblem {
  folder: string;
  kind: 'no_entry' | 'load_error' | 'no_tools' | 'incomplete_tool' | 'name_taken' | 'bad_manifest' | 'undeclared_tool' | 'missing_tool';
  tool?: string;
  detail?: string;
}

// ── X (Herramientas → X): the user's X accounts, connected to their own X app ──
export interface XAccount {
  /** X's numeric user id. */
  id: string;
  username: string;
  name: string;
  avatar?: string;
  status: 'connected' | 'reauth';
  connectedAt: string;
  refreshedAt?: string;
  /** The agents allowed to use this account (kept by the API). */
  agents: string[];
  /** The user says the account is X Premium: long posts and long videos are allowed. */
  premium?: boolean;
  /** What the account was connected for (never more than its scopes allow). */
  grants: XGrant[];
  /** The OAuth scopes X granted, and the ones its uses would ask for today that it lacks (a new sign-in adds them). */
  scopes: string[];
  missingScopes: string[];
  /** The most this account may spend in a month by HydraOps' estimate (null: no cap), and what it has. */
  monthlyCapUsd: number | null;
  spentThisMonthUsd: number;
  /** Mentions polled every `intervalMinutes`; each new one becomes a task for `agent`. */
  listen: { mentions: boolean; dms: boolean; agent: string; intervalMinutes: number; dmIntervalMinutes: number };
  listenState: { lastCheckAt: number | null; lastNew: number; total: number; lastError: string | null; sinceId: string | null; dmLastCheckAt: number | null; dmLastNew: number; dmTotal: number; dmLastError: string | null; dmSinceId: string | null };
}
/** A permission group of an X account: what the user connected it for. */
export type XGrant = 'read' | 'publish' | 'engage' | 'messages';
export const X_GRANTS: XGrant[] = ['read', 'publish', 'engage', 'messages'];
export interface XIntegration {
  enabled: boolean;
  /** The most one task may spend reading X (no approval is asked for reads). */
  taskReadBudgetUsd: number;
  /** The month the spending figures are for (UTC, YYYY-MM). */
  month: string;
  /** The shortest polling interval the server takes, in minutes. */
  listenMinMinutes: number;
  appConfigured: boolean;
  clientId?: string;
  /** The callback registered in the X app: the user's own copy of the forwarding page (empty until saved). */
  redirectUri: string;
  accounts: XAccount[];
  pending: { url: string; expiresAt: string; finishing?: boolean } | null;
  lastError?: string;
  /** Set by the manual finish: the account that just came in. */
  connected?: { username: string };
}

// ── Google Drive (Herramientas → Google Drive): the user's Drive accounts, through the same OAuth client ──
/** How far an account reaches: the files HydraOps creates, the whole Drive to read, the whole Drive. */
export type DriveLevel = 'own' | 'read' | 'full';
export const DRIVE_LEVELS: DriveLevel[] = ['own', 'read', 'full'];
export interface DriveAccount {
  /** Google's stable account id. */
  id: string;
  email: string;
  name: string;
  avatar?: string;
  level: DriveLevel;
  status: 'connected' | 'reauth';
  connectedAt: string;
  /** Why Google's Drive MCP server refuses the account, in Google's words, while it does. */
  refused?: string;
  /** The agents allowed to use this account (kept by the API). */
  agents: string[];
}
/** Google's gwscli, which carries the files too large for a request. `signed`: its signature is checked on this system. */
export interface DriveGwscli { supported: boolean; source?: string; signed: boolean; maxBytes: number; installed?: { version: string; sha256: string; size: number; installedAt: string } }
export interface DriveIntegration {
  gwscli?: DriveGwscli;
  /** Only in the answer to `check`: Google has a newer one. */
  gwscliUpdate?: boolean;
  enabled: boolean;
  /** Whether there is a Google OAuth client: the one Gmail uses too. */
  appConfigured: boolean;
  redirectUri: string;
  accounts: DriveAccount[];
  pending: { url: string; expiresAt: string; level: DriveLevel; finishing?: boolean } | null;
  lastError?: string;
}

// ── Gmail (Herramientas → Gmail): the user's Gmail accounts, connected to their own Google OAuth client ──
export interface GmailAccount {
  /** Google's stable account id. */
  id: string;
  email: string;
  name: string;
  avatar?: string;
  status: 'connected' | 'reauth';
  connectedAt: string;
  refreshedAt?: string;
  /** The road its mail takes: Google's Gmail MCP server, or the Gmail API directly. */
  via?: 'mcp' | 'api';
  /** Why Google's MCP server refused the account, in Google's words, when it did. */
  mcpRefusal?: string;
  /** The agents allowed to use this account (kept by the API). */
  agents: string[];
  /** What the account was connected for (never more than its scopes allow). */
  grants: GmailGrant[];
  scopes: string[];
  /** New mail matching `query` looked for every `intervalMinutes`; each new message becomes a task for `agent`. */
  listen: GmailListen;
  listenState: { lastCheckAt: number | null; lastNew: number; total: number; lastError: string | null; today: number; skippedToday: number };
}
/** What the listening agent is asked to do with a new message: tell the user, or also leave an answer as a draft. */
export type GmailListenMode = 'notice' | 'draft';
export interface GmailListen { on: boolean; agent: string; intervalMinutes: number; query: string; mode: GmailListenMode; dailyLimit: number }
/** A permission group of a Gmail account: what the user connected it for. */
export type GmailGrant = 'read' | 'compose' | 'send' | 'organize';
export const GMAIL_GRANTS: GmailGrant[] = ['read', 'compose', 'send', 'organize'];
/** What a push would send: the branch, where to, and its commits (the newest first, up to 20 of `total`). */
export interface GitPushPreview {
  repo: string;
  branch: string;
  remote: string;
  /** owner/repository on GitHub. */
  target: string;
  newBranch: boolean;
  total: number;
  commits: { hash: string; subject: string; author: string; date: string }[];
  /** Commits made as someone other than the GitHub account whose key pushes them: that account, and who. */
  otherAuthors?: { account: string; people: { name: string; email: string; commits: number }[] };
}
/** What a held call would touch, as the server read it from the stored call: the messages (or threads) of a gmail_tidy, the commits of a push. */
/** Where web_search looks: the SearXNG in use (typed by the user, or given by an installed service), or none. */
export interface WebSearchSettings { searxngUrl: string | null; source: 'manual' | 'service' | null; manualUrl: string; serviceUrl: string | null }

export interface DockerEngine { available: boolean; engine?: string; version?: string; desktop?: boolean; reason?: 'not_installed' | 'not_running'; detail: string }
export interface ServiceCatalogEntry { id: string; name: string; description: string; version: string; license: string; sizeMB: number; internet: 'web' | 'none'; port?: number }
/** What a newer recipe asks for beyond what the installed service has. */
export interface ServiceUpdateMore { web?: true; gpu?: true; caps?: string[]; writableRoot?: true; runsAsRoot?: true; volumes?: string[]; memoryMB?: number; connection?: true }
export interface ServiceUpdatePreview { id: string; name: string; from: string; to: string; imageChanges: boolean; more: ServiceUpdateMore }
export interface InstalledService { /** A newer recipe where it came from: the version it can be updated to. */ update?: { version: string }; /** The names of the secrets HydraOps generated for it. */ secretNames?: string[]; id: string; name: string; version: string; image: string; hostPort?: number; internet: 'web' | 'none'; installedAt: string; by: string; origin?: 'catalog' | 'user' | 'agent'; gpu?: boolean; state: string; noWeb?: boolean; /** It runs and its port on this computer is not open: nothing reaches it at its address. */ noAddress?: boolean; relayState?: string; url?: string }
/** A recipe of the user's own ("My services"): what it asks for, or why this version cannot read it. */
export interface MyServiceRecipe {
  id: string; savedAt: string; by?: string; recipe: unknown; problem?: string; needsNewer?: boolean;
  name?: string; description?: string; image?: string; pinned?: boolean; sizeMB?: number; port?: number | null; internet?: 'web' | 'none'; gpu?: boolean;
  volumes?: string[]; memoryMB?: number; cpus?: number; user?: string | null; writableRoot?: boolean; capAdd?: string[]; provides?: string[]; connection?: boolean; files?: RecipeFile[];
}
export interface ServicesOverview { engine: DockerEngine; source: string; catalog: ServiceCatalogEntry[]; catalogError: string | null; installed: InstalledService[]; /** Installs asked for and not finished, also the ones another view or an agent's card started. */ installing?: { id: string; name: string; since: string }[]; mine?: MyServiceRecipe[] }
export interface DockerContainer { name: string; state: string; status: string; role: string; image: string }
/** services_install: the recipe an agent proposes, as the catalog has it. */
/** What installing a service answers. `connection` is there when its recipe offers one: the name it was added under, or why it was not. */
export interface ServiceInstallResult { success: boolean; service: InstalledService; connection?: { server?: string; problem?: 'name_taken' | 'failed' } }
/** A file a recipe writes out: where the service finds it and, on a card, its whole text. */
export interface RecipeFile { path: string; at: string; executable: boolean; content?: string }
export interface ServiceProposal { files?: RecipeFile[]; id: string; name: string; description: string; version: string; license: string; source: string; image: string; sizeMB: number; port: number | null; internet: 'web' | 'none'; volumes: string[]; memoryMB: number; provides: string[]; connection?: boolean; connectionAt?: string | null; pinned?: boolean; gpu?: boolean; looser?: boolean; args?: string[]; env?: string[]; secrets?: string[]; tmpfs?: string[]; health?: string | null; cpus?: number; user?: string | null; writableRoot?: boolean; capAdd?: string[]; mounts?: string[] }
export interface HeldPreview {
  kind: 'gmail_messages' | 'git_push' | 'calendar' | 'addon' | 'service' | 'drive' | null;
  /** drive: what a change in Google Drive touches. `others`: who else sees it; null when Google does not say. */
  drive?: {
    account?: string; problem?: string;
    files?: { id: string; name: string; type: string; folder: boolean; link?: string; others?: string[] | null; missing?: boolean }[];
    folder?: { name: string; others: string[] | null };
    source?: { name: string; size: number; path: string };
    /** drive_edit on a sheet: every cell it writes, whole, with what each has now (`beforeLength`: that was cut, and this is how long it is). */
    cells?: { tab: string; list: { cell: string; before: string; beforeLength?: number; after: string; wasFormula?: boolean }[] };
    /** drive_edit on a document: how many times the text is there, and the first ones with what is around them. */
    matches?: { count: number; samples: { before: string; after: string }[] };
    /** The images, HTML or formulas of a new file that could make Google visit an address. */
    reaches?: string[];
    /** Google could not be asked: the account, the folder and who sees it are missing here. */
    unread?: boolean;
  };
  /** service: the recipe was written by the agent (services_recipe_install), not taken from the catalog. */
  written?: boolean;
  /** service: the proposal is a change to an installed service: what differs from the recipe it runs from, and what the new one asks for beyond what the service has. */
  change?: { changes: { field: string; before: string; after: string }[]; imageChanges: boolean; more: ServiceUpdateMore };
  push?: GitPushPreview;
  /** git_push: why the repository could not be read. calendar: not_found | ambiguous | invalid_id | removed. addon: why the proposal cannot be an add-on. */
  problem?: string;
  /** calendar: the entry a change or a removal is about, as it stands now. */
  entry?: { id?: string; title: string; date?: string; time?: string | null; timezone?: string; kind?: string; owner?: string; repeat?: string };
  /** addon: the add-on an agent proposes, with every file, and how it stands against what is installed. */
  manifest?: AddonPreview['manifest'];
  files?: { path: string; content: string }[];
  findings?: AddonImportFinding[];
  taken?: string[];
  state?: 'install' | 'update' | 'taken' | 'not_newer';
  bundle?: AddonPreview['bundle'];
  installed?: { version: string; edited: string[] };
  changes?: AddonPreview['changes'];
  account?: string;
  threads?: boolean;
  items?: { id: string; from: string; subject: string; at: number | null; count?: number; missing?: boolean }[];
  /** service: the recipe proposed, the engine, and whether it is installed already. */
  already?: boolean;
  service?: ServiceProposal;
  engine?: DockerEngine;
  detail?: string;
}
export interface GmailIntegration {
  enabled: boolean;
  appConfigured: boolean;
  clientId?: string;
  /** Where Google sends the browser back: this HydraOps' own loopback address (nothing to register). */
  redirectUri: string;
  /** The shortest polling interval the server takes, in minutes, and the filter an account listens with until the user writes one. */
  listenMinMinutes: number;
  listenDefaultQuery: string;
  accounts: GmailAccount[];
  pending: { url: string; expiresAt: string; finishing?: boolean } | null;
  lastError?: string;
  /** Set by the manual finish: the account that just came in. */
  connected?: { email: string };
}

// External integrations (Herramientas). Telegram is the first connector.
export interface TelegramIntegration {
  enabled: boolean;
  tokenConfigured: boolean;
  allowlist: number[];
  pairingCode: string;
  defaultAgent: string;
  notifications?: { cron?: boolean; cronFailures?: boolean; heldActions?: boolean };
}

/** One of the user's GitHub keys: `tool` is what an agent's tools profile names to use it. */
export interface GitHubKey {
  id: string;
  tool: string;
  configured: boolean;
  /** HydraOps itself refuses every write made with it, whatever the token allows. */
  readOnly: boolean;
  /** The account GitHub reports for the token. */
  account?: string;
  /** GitHub answered that it does not accept the token (missing a piece, expired or revoked). */
  rejected?: boolean;
  /** The agents whose profile points at this key. */
  agents: string[];
}

export interface GitHubIntegration {
  enabled: boolean;
  /** Whether any key holds a token. */
  tokenConfigured: boolean;
  keys: GitHubKey[];
  maxKeys: number;
}

/** A project: a folder with code, one agent and a chat of its own (the channel). */
export interface Project {
  id: string;
  name: string;
  folder: string;
  agentId: string;
  /** The agent was deleted: the project needs another one. */
  agentMissing: boolean;
  /** Also load the agent's own memory in this project's chat. */
  agentMemory: boolean;
  /** Whether this project's approvals are also announced on Telegram. */
  telegramApprovals?: boolean;
  channel: string;
  /** The branch the agent's copies are on. */
  branch: string;
  /** HydraOps.md: none in the folder, the one the user accepted, or one waiting to be accepted. */
  instructions: 'none' | 'accepted' | 'pending';
  createdAt: string;
  /** Who the project's commits are made as, when the user chose it. Absent: the computer's Git says. */
  commitAuthor?: ProjectCommitAuthor;
}

/** How many files a first commit would take (`null`: not counted in time; `more`: the count stopped early) and the folders that hold most of them. */
export interface FirstCommitCount { files: number | null; more: boolean; top: { name: string; files: number }[] }
/** For the card that offers to make a folder a repository. `kinds`: what the folder was told to be, when it has no .gitignore; `withGitignore`: the count with the offered one. */
export interface ProjectInitPreview { hasGitignore: boolean; kinds: { id: string; title: string }[]; plain: FirstCommitCount; withGitignore?: FirstCommitCount; large: number }

/** A project's commit author: the account of a GitHub key (`key`: 01, 02…) or a name and an address typed in. */
export interface ProjectCommitAuthor {
  source: 'key' | 'custom';
  key?: string;
  name: string;
  email: string;
}

export interface ProjectServer {
  name: string;
  command: string;
  /** The folder of the project it runs in. */
  cwd: string;
  status: 'running' | 'stopped';
  /** The address it printed, when it printed one. */
  url: string | null;
  startedAt: string;
  stoppedAt: string | null;
  exitCode: number | null;
  note: string | null;
}

export interface ProjectChange {
  path: string;
  state: 'added' | 'modified' | 'deleted';
  /** Lines added and removed; null for a file that is not text. */
  added: number | null;
  removed: number | null;
}

export interface ProjectDetail {
  project: Project;
  /** `tracked`: the project's own files (HydraOps.md, ProjectMemory.md) this repository already follows. */
  repos: { prefix: string; source: string; branch: string | null; behind: boolean; tracked?: string[] }[];
  /** Repositories that cannot be worked on now, in words. */
  problems: { prefix: string; error: string; code: 'folder_missing' | 'read_only' | 'no_repository' | 'no_commits' | 'no_git' | 'copy_failed' }[];
  changes: ProjectChange[];
  /** The programs of the project that are kept running (a development server), as they are now. */
  servers?: ProjectServer[];
  /** The secrets files of the user's folder a server can be given, and the ones chosen. */
  secrets?: { available: string[]; chosen: string[] };
  /** Where the agent's commands run once the user approves one: this computer's system and shell, in words. */
  commands?: { system: string; shell: string; described: string } | null;
  /** The agent is at work: accepting and discarding wait. */
  busy: boolean;
  memoryChars: number;
  /** What the agent says its pending change does, in one line: offered as the commit's message. */
  suggestedMessage?: string;
  /** Who a commit made in the project is made as now, as Git answers (`own`: set in the repository itself), and the GitHub key an author can be taken from: the one the project's agent works with (`otherKey`: the author was taken from another one). */
  author?: { now: { name: string; email: string; own: boolean } | null; keys: { id: string; account?: string }[]; otherKey?: boolean };
  /** The connections that work on this project's folder in its chat, and whether the project's agent was given each. */
  connections?: { name: string; agentHasIt: boolean }[];
}

/** One file of the agent's copy, as the editor of the project's tab gets it. */
export interface ProjectFile {
  path: string;
  text: string;
  /** A fingerprint of the text: a save says which text it started from. */
  hash: string;
  state: ProjectChange['state'] | null;
  /** Lines (1-based) that differ from the user's commit. */
  changedLines: number[];
  /** Where the file is in the user's own folder. */
  source: string;
}

export interface ProjectAcceptResult {
  prefix: string;
  ok: boolean;
  commit?: string;
  branch?: string;
  files?: number;
  reason?: 'identity' | 'detached' | 'conflict' | 'local_changes' | 'git';
  detail?: string;
}

/** The git tools: on or off, the folders they may work in, and what is installed on this computer. */
export interface GitFolderState {
  folder: string;
  state: 'repository' | 'holds' | 'inside' | 'none' | 'missing';
  repos?: number;
}

export interface GitIntegration {
  enabled: boolean;
  /** The GitHub token of the GitHub card: what a push, a pull or a clone uses. */
  tokenConfigured: boolean;
  folders: string[];
  /** What each allowed folder is: a repository, a folder that holds some, or neither. */
  folderStates?: GitFolderState[];
  /** The installed Git's version, or null when Git is not installed (or not on the PATH). */
  git: string | null;
  lfs: string | null;
}

export interface CivitaiIntegration {
  enabled: boolean;
  tokenConfigured: boolean;
  tokenValid?: boolean;
  account?: string;
  /** Adult content in the civitai tools' answers: off unless the user turns it on. */
  allowAdult: boolean;
}

export interface HuggingFaceIntegration {
  enabled: boolean;
  tokenConfigured: boolean;
  /** Asked to Hugging Face when the card opens: false when the stored token is refused. */
  tokenValid?: boolean;
  account?: string;
  /** "read", "write" or "fineGrained". */
  tokenRole?: string;
}

// ── Skills (Herramientas → Skills) ──
export interface InstalledSkill {
  name: string;
  description: string;
  author: string;
  version: string;
  tools: string[];
  source: 'catalog' | 'github' | 'agent' | 'manual' | 'builtin' | 'addon';
  /** addon: the add-on of the user that brought it; it comes and goes with that add-on. */
  addon?: string;
  /** github: where it came from, so it can be updated. */
  origin?: { repo: string; ref: string; commit: string; path: string };
  /** github: where the copy stands against its folder in the repository (asked when the view opens). */
  update?: { state: 'current' | 'available' | 'gone' | 'unknown'; /** unknown: when GitHub answers again. */ retryAt?: number };
  agentId?: string;
  installedAt?: string;
  files: string[];
  hasScripts: boolean;
  invalid?: string;
}

// ── Skills from GitHub (any public repository in the Agent Skills format) ──
export interface GitHubSkillFile { path: string; size: number; status: 'text' | 'code' | 'script' | 'too-large' | 'not-allowed' }

export interface GitHubSkillPreview {
  name: string;
  description: string;
  author: string;
  version: string;
  tools: string[];
  /** The folder in the repository ('' = root). */
  path: string;
  folder: string;
  license: string;
  needsTerminal: boolean;
  files: GitHubSkillFile[];
  totalBytes: number;
  installable: boolean;
  reason?: string;
  unread?: boolean;
  /** Already installed under this name: from this same origin, or from elsewhere. */
  installed?: 'same' | 'other';
}

export interface GitHubRepoPreview {
  owner: string;
  repo: string;
  ref: string;
  commit: string;
  description: string;
  stars: number;
  license: string | null;
  path: string;
  skills: GitHubSkillPreview[];
  skipped: number;
  truncated: boolean;
}

export interface GitHubSkillDetail {
  preview: GitHubSkillPreview;
  text: string;
  files: { path: string; content: string }[];
  skipped: GitHubSkillFile[];
  origin: { repo: string; ref: string; commit: string; path: string };
  findings: SkillFinding[];
  installed?: 'same' | 'other';
}

export interface GitHubInstallResult { results: { name: string; path?: string; ok: boolean; error?: string }[]; installed: number }

export interface CatalogSkill {
  name: string;
  description: string;
  author: string;
  version: string;
  tools: string[];
  fileCount: number;
}

export interface SkillsState {
  enabled: boolean;
  dir: string;
  installed: InstalledSkill[];
  agents: { id: string; name: string; canUse: boolean; canCreate: boolean }[];
  pending: (HeldAction & { findings?: SkillFinding[] })[];
  /** The agents' list of skills holds `limit` of them, in name order: the installed ones it leaves out. */
  list?: { limit: number; unlisted: string[] };
}

export interface SkillFinding {
  severity: 'high' | 'info';
  code: string;
  file: string;
  detail: string;
}

export interface SkillPreview {
  files: { path: string; content: string }[];
  findings: SkillFinding[];
}

// ── Connections (Herramientas → Connections): MCP servers from the catalog ──
export type McpToolClass = 'neutral' | 'read' | 'acts' | 'both' | 'approve';

export interface ConnectionServer {
  name: string;
  switch: 'on' | 'off';
  state: 'connecting' | 'connected' | 'failed' | 'timeout' | 'disconnected' | 'off' | 'unknown' | 'unused';
  toolCount: number;
  /** Tools the server publishes that its config does not classify (they are treated as read + act). */
  unclassified: number;
  error?: string;
  /** Set when the entry came from the catalog; null for a server configured by hand. */
  /** `outOfDate`: installed at this version by an app that left out a field the preset has; updating writes it whole. */
  preset: { name: string; version: string; modified: boolean; outOfDate?: boolean } | null;
  /** Set when an add-on of the user brought it: it is updated and removed with that add-on. */
  addon?: string;
  /** The Docker service this connection came with (its id): it is added and removed with that service. */
  service?: string;
  /** That service's recipe was written by an agent: each call of a tool the user has not classified asks. */
  unreviewed?: boolean;
  classified: boolean;
  launcher: string;
  agents: string[];
}

export interface CatalogConnection {
  name: string;
  title: string;
  description: string;
  version: string;
  launcher: string;
  toolCount: number;
}

/** The folder a connection starts in once its variables are filled in (null: none set), and whether it exists here. */
export interface ResolvedCwd { path: string | null; found: boolean | null }

export interface ConnectionPreview {
  preset: {
    name: string; title: string; description: string; version: string; author: string; homepage?: string;
    requires: { launcher: string; notes: string[]; setup: { run?: string; then?: string }[] };
    server: { command?: string; args?: string[]; cwd?: string; env?: Record<string, string>; url?: string; headers?: Record<string, string>; toolTimeoutSeconds?: number };
    /** The keys the connection takes: typed in its card after installing, kept in the key store. */
    secrets?: { name: string; label?: string; helpUrl?: string; optional?: boolean }[];
    toolRisk: Record<string, McpToolClass>;
    toolsMd: string;
    tips: string[];
  };
  readme: string;
  commandLine: string;
  conflict: 'none' | 'manual' | 'installed' | 'update' | 'modified';
  /** When this connection is installed: its server name, the values of its variables, and the folder it starts in. */
  installed: { server: string; env: Record<string, string>; cwd: ResolvedCwd } | null;
  installedVersion: string | null;
  launcher: { name: string; found: boolean | null; hint: { command?: string; url: string } | null };
}

// Tool usage tracking (Agents + Stats)
export interface AgentToolGranted { name: string; source: string; description: string; /** The connection the tool comes from, when it is a connection's. */ server?: string; }
export interface ToolUsageStat { toolName: string; source: string; count: number; blocked: number; errors: number; lastUsedAt: number; }
export interface AgentToolsReport {
  agentId: string;
  days: number;
  declared: string[];               // raw tools.md bullets
  granted: AgentToolGranted[];      // resolved through the gate (e.g. github → 10)
  usage: ToolUsageStat[];           // what the agent actually called in the window
}
export interface GlobalToolStat extends ToolUsageStat { agents: string[]; }
export interface AgentUsageStat { agentId: string; count: number; blocked: number; tools: number; }
export interface ToolUsageReport {
  days: number;
  totals: { calls: number; blocked: number; errors: number; agents: number; tools: number; };
  byTool: GlobalToolStat[];
  byAgent: AgentUsageStat[];
}

/** Where a connection's sign-in is: who signed in is the service's to know, never shown here. */
export interface ConnectionSignIn {
  state: 'disconnected' | 'signing_in' | 'finishing' | 'connected' | 'reauth';
  connectedAt?: string;
  url?: string;
  /** While signing in: the host of the page and the host that gives the permission. */
  pageHost?: string;
  tokenHost?: string;
  /** The host of the connection itself: it receives the permission and uses it. */
  connectionHost?: string;
  otherHosts?: string[];
  /** Some of those hosts is not the connection's own: the page opens only after the user has seen them and gone on (`confirmed`, for this attempt). */
  confirmHosts?: boolean;
  confirmed?: boolean;
  /** Names the attempt these hosts are of; sent back with the confirmation. */
  attempt?: string;
  expiresAt?: string;
  error?: string;
}

export interface McpServerStatus {
  name: string;
  switch: 'on' | 'off';
  state: 'connecting' | 'connected' | 'failed' | 'timeout' | 'disconnected' | 'off' | 'unknown' | 'unused';
  toolCount: number;
  transport: string;
  error?: string;
  /** The keys this connection takes: saved in the key store, never in its entry. */
  secrets?: ConnectionSecret[];
  /** Set when an add-on of the user brought it. */
  addon?: string;
  /** The connection is a program started on this computer: its key is handed to that program when it starts. */
  localProgram?: boolean;
  /** The user signs in to it with an account, in a browser, instead of typing a key. */
  signIn?: boolean;
  /** The connection names a key and its address would carry it in the clear (plain http on the internet): no key is kept for it. */
  insecureSecret?: 'cleartext' | 'not_http';
}

/** One key of a connection: its name, what to call it, and whether it is stored (never its value). */
export interface ConnectionSecret {
  name: string;
  label?: string;
  helpUrl?: string;
  optional?: boolean;
  configured: boolean;
}

export interface McpStatusResponse {
  servers: McpServerStatus[];
  lastUpdatedAt: string | null;
  summary: { total: number; connected: number; off: number; errors: number };
}

// Field names follow the API's GET/POST /config contract (camelCase → mapped
// server-side to ENV keys via envMapping)
export interface AppConfig {
  natsUrl: string;
  openaiKey: string;
  anthropicKey: string;
  geminiKey: string;
  groqKey: string;
  xaiKey: string;
  leonardoKey: string;
  openrouterKey: string;
  mistralKey: string;
  deepseekKey: string;
  qwenKey: string;
  kimiKey: string;
  glmKey: string;
  minimaxKey: string;
  braveKey: string;
  telegramBotToken: string;
  githubToken: string;
  huggingfaceToken: string;
  civitaiKey: string;
  localLlmUrl: string;
  localLlmKey: string;
  localLlmModel: string;
  lmstudioUrl?: string;
  lmstudioKey?: string;
  /** The context LM Studio's models are loaded with, in tokens; empty = LM Studio decides. */
  lmstudioContext?: string;
  defaultModel: string;
  /** The model that picks the agent for a main-chat message; empty = the default model. */
  routerModel?: string;
  logLevel: string;
  /** How the key store is protected (read-only, from the API). */
  keystore?: { encrypted: boolean; protection: 'keyring' | 'passphrase' | 'file'; detail: string } | null;
  /** Tools on demand: 'on' (default) | 'off'. */
  toolsOnDemand?: string;
  /** Minutes one model round may take to answer; empty = 10 in the cloud, 15 with the local model. */
  roundTimeoutMin?: string;
}

export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  type?: 'chat' | 'coder' | 'image' | 'video' | 'audio' | 'embedding' | 'other';
  isImage?: boolean;
  isVideo?: boolean;
  isCoder?: boolean;
  emoji?: string;
}

/** The ChatGPT plan (Sign in with ChatGPT), as the key-proxy reports it. */
export interface ChatGPTStatus {
  connected: boolean;
  status: 'disconnected' | 'connected' | 'reauth';
  email?: string;
  name?: string;
  connectedAt?: string;
  models: { slug: string; name: string }[];
  modelsAt?: string;
  pending: { url: string; expiresAt: string; finishing?: boolean } | null;
  lastError?: string;
}

export interface StatsData {
  tasks: { total: number; completed: number; failed: number; pending: number; cancelled?: number };
  avgResponseMs: number;
  totalTokens: number;
  activeAgents: number;
  totalAgents: number;
  workersOnline: number;
  system: { cpuPercent: number; ramUsedBytes: number; ramTotalBytes: number; ramPercent: number };
  perAgent: {
    agentId: string;
    online: boolean;
    total: number;
    completed: number;
    failed: number;
    tokens: number;
    avgMs: number;
    /** Times a completed task of this agent opened a skill, and the most used ones. */
    skillUses: number;
    skills: { name: string; count: number }[];
  }[];
  tasksPerDay: { date: string; count: number }[];
}

export interface AuthStatus {
  enabled: boolean;        // hay un HYDRA_AUTH_TOKEN configurado en el servidor
  required: boolean;       // ESTA conexión necesita token (false desde loopback)
  authenticated: boolean;  // la sesión actual ya lo presenta
}

export interface VersionInfo {
  current: string | null;
  latest: string | null;
  updateAvailable: boolean;
  url: string | null;
  /** When GitHub was last asked about the latest release (ms since epoch). */
  checkedAt?: number;
  /** Why the last check brought no version: the network, GitHub's hourly limit, or no release. */
  checkError?: 'offline' | 'rate_limited' | 'no_release' | null;
  /** Where the agents, chats and settings live. */
  dataDir?: string;
  /** Running from source: the data folder is the clone itself. */
  fromSource?: boolean;
}

export interface SelfUpdateStatus {
  status: 'idle' | 'queued' | 'running' | 'restarting' | 'success' | 'error';
  tag?: string;
  log?: string;
  error?: string;
  /** The step in progress (1-based) of `steps`, with a short key the UI translates. */
  step?: number;
  steps?: number;
  stepKey?: string;
}

export interface BackupEntry {
  name: string;
  kind: 'manual' | 'before-update' | 'before-restore';
  label: string;
  at: string;
  version: string;
  items: string[];
  storage: boolean;
  keys: boolean;
  size: number;
  /** Still in the old place, inside the data folder. */
  legacy?: boolean;
}

export interface RestoreState {
  status: 'idle' | 'queued' | 'running' | 'restarting' | 'success' | 'error';
  name?: string;
  error?: string;
  kept?: string;
  restored?: string[];
  finishedAt?: number;
}

export interface BackupsInfo {
  dir: string;
  supervisor: 'desktop' | 'server' | 'none';
  restore: RestoreState | null;
  backups: BackupEntry[];
}

export interface DocsPage {
  slug: string;
  file: string;
  title: Record<string, string>; // idioma → título ("es", "en")
}

export interface DocsManifest {
  pages: DocsPage[];
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private base = environment.apiUrl;

  constructor(private http: HttpClient) {}

  // ── Auth ──
  login(token: string): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/login`, { token });
  }

  logout(): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/logout`, {});
  }

  getAuthStatus(): Observable<AuthStatus> {
    return this.http.get<AuthStatus>(`${this.base}/auth/status`);
  }

  // ── Version ──
  /** `refresh`: ask GitHub again instead of the API's cached answer. */
  getVersion(refresh = false): Observable<VersionInfo> {
    return this.http.get<VersionInfo>(`${this.base}/version${refresh ? '?refresh=1' : ''}`);
  }

  // ── Self-update (instalación desde código) ──
  selfUpdate(): Observable<{ started: boolean; tag: string }> {
    return this.http.post<{ started: boolean; tag: string }>(`${this.base}/self-update`, {});
  }

  /** The copy of the installation the installed app makes before installing version `to`. */
  backupBeforeUpdate(to: string): Observable<BackupEntry> {
    return this.http.post<BackupEntry>(`${this.base}/backups/before-update`, { to });
  }

  selfUpdateStatus(): Observable<SelfUpdateStatus> {
    return this.http.get<SelfUpdateStatus>(`${this.base}/self-update/status`);
  }

  // ── Backups (copies of the installation, System view) ──
  getBackups(): Observable<BackupsInfo> {
    return this.http.get<BackupsInfo>(`${this.base}/backups`);
  }

  createBackup(opts: { storage: boolean; keys: boolean; label?: string }): Observable<BackupEntry> {
    return this.http.post<BackupEntry>(`${this.base}/backups`, opts);
  }

  deleteBackup(name: string): Observable<{ ok: boolean }> {
    return this.http.delete<{ ok: boolean }>(`${this.base}/backups/${encodeURIComponent(name)}`);
  }

  restoreBackup(name: string): Observable<{ started: boolean; name: string; cancelled: number }> {
    return this.http.post<{ started: boolean; name: string; cancelled: number }>(`${this.base}/backups/${encodeURIComponent(name)}/restore`, {});
  }

  restoreStatus(): Observable<RestoreState> {
    return this.http.get<RestoreState>(`${this.base}/backups/restore/status`);
  }

  // ── Docs ──
  getDocsManifest(): Observable<DocsManifest> {
    return this.http.get<DocsManifest>(`${this.base}/docs/manifest.json`);
  }

  getDocPage(lang: string, file: string): Observable<string> {
    return this.http.get(`${this.base}/docs/${lang}/${file}`, { responseType: 'text' });
  }

  // ── Agents ──
  getAgents(): Observable<Agent[]> {
    return this.http.get<Agent[]>(`${this.base}/agents`);
  }

  markAgentRead(agentId: string): Observable<void> {
    return this.http.patch<void>(`${this.base}/agents/${agentId}/mark-read`, {});
  }

  uploadAvatar(agentId: string, file: File): Observable<{ success: boolean; avatarUrl: string }> {
    const form = new FormData();
    form.append('avatar', file);
    return this.http.post<{ success: boolean; avatarUrl: string }>(
      `${this.base}/agents/${agentId}/avatar`, form
    );
  }

  getAgentConfig(agentId: string): Observable<Record<string, unknown>> {
    return this.http.get<Record<string, unknown>>(`${this.base}/agents/${agentId}/config`);
  }

  saveAgentConfig(agentId: string, config: { model: string; workerType?: string; graphicEngine?: string; graphicFormat?: string; resolution?: string; securityMode?: string; maxSteps?: number | null; historyLevel?: string | null }): Observable<void> {
    return this.http.post<void>(`${this.base}/agents/${agentId}/config`, config);
  }

  renameAgent(agentId: string, newId: string): Observable<{ success: boolean; id: string }> {
    return this.http.patch<{ success: boolean; id: string }>(`${this.base}/agents/${agentId}/rename`, { newId });
  }

  createAgent(payload: { name: string; workerType: string; model?: string }): Observable<{ id: string; name: string }> {
    return this.http.post<{ id: string; name: string }>(`${this.base}/agents`, payload);
  }

  getAgentFiles(agentId: string): Observable<string[]> {
    return this.http.get<string[]>(`${this.base}/agents/${agentId}/files`);
  }

  getAgentFile(agentId: string, filename: string): Observable<{ content: string }> {
    return this.http.get<{ content: string }>(`${this.base}/agents/${agentId}/files/${filename}`);
  }

  saveAgentFile(agentId: string, filename: string, content: string): Observable<{ success: boolean }> {
    return this.http.put<{ success: boolean }>(`${this.base}/agents/${agentId}/files/${filename}`, { content });
  }

  // ── Tasks / Chat ──
  getTasks(channel: string): Observable<ChatMessage[]> {
    const params = new HttpParams().set('channel', channel);
    return this.http.get<ChatMessage[]>(`${this.base}/tasks`, { params });
  }

  createTask(prompt: string, channel: string, opts?: { mode?: 'plan' }): Observable<Task> {
    // In an agent's chat the answer starts unread: the chat marks it read once it is on
    // screen, and until then the agent shows it in the list. 'main' and a project's chat
    // have no agent whose chat would mark it read.
    const startsUnread = channel !== 'main' && !channel.startsWith('project:');
    return this.http.post<Task>(`${this.base}/tasks`, { prompt, channel, ...(startsUnread ? { isRead: false } : {}), ...(opts?.mode ? { mode: opts.mode } : {}) });
  }

  // ── /plan ──
  approvePlan(taskId: string, text?: string): Observable<{ plan: Plan; executionTaskId: string }> {
    return this.http.post<{ plan: Plan; executionTaskId: string }>(`${this.base}/plans/${taskId}/approve`, text ? { text } : {});
  }

  discardPlan(taskId: string): Observable<{ plan: Plan }> {
    return this.http.post<{ plan: Plan }>(`${this.base}/plans/${taskId}/discard`, {});
  }

  revisePlan(taskId: string, text: string): Observable<{ taskId: string; version: number }> {
    return this.http.post<{ taskId: string; version: number }>(`${this.base}/plans/${taskId}/revise`, { text });
  }

  listCommands(): Observable<CommandSpec[]> {
    return this.http.get<CommandSpec[]>(`${this.base}/commands`);
  }

  runCommand(line: string, conversationId: string): Observable<CommandResult> {
    return this.http.post<CommandResult>(`${this.base}/commands`, { line, transport: 'app', senderId: 'app', conversationId });
  }

  // One Shot: compile a flow diagram (nodes + directed edges) into a single
  // self-contained prompt, using the configured LLM (synchronous).
  compilePrompt(graph: PromptGraph, agentId?: string): Observable<{ prompt: string }> {
    return this.http.post<{ prompt: string }>(`${this.base}/prompt/compile`, { graph, agentId });
  }

  getTask(id: string): Observable<Task> {
    return this.http.get<Task>(`${this.base}/tasks/${id}`);
  }

  cancelTask(id: string): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/tasks/${id}/cancel`, {});
  }

  /** What a held call would touch, for the calls whose arguments are ids (the messages of a gmail_tidy). */
  getWebSearch(): Observable<WebSearchSettings> { return this.http.get<WebSearchSettings>(`${this.base}/system/web-search`); }
  saveWebSearch(searxngUrl: string): Observable<WebSearchSettings> { return this.http.post<WebSearchSettings>(`${this.base}/system/web-search`, { searxngUrl }); }
  getDocker(): Observable<{ engine: DockerEngine; containers: DockerContainer[] }> {
    return this.http.get<{ engine: DockerEngine; containers: DockerContainer[] }>(`${this.base}/docker`);
  }
  getServices(refresh = false): Observable<ServicesOverview> {
    return this.http.get<ServicesOverview>(`${this.base}/services${refresh ? '?refresh=1' : ''}`);
  }
  installService(id: string): Observable<ServiceInstallResult> {
    return this.http.post<{ success: boolean; service: InstalledService }>(`${this.base}/services/${encodeURIComponent(id)}/install`, {});
  }
  saveMyRecipe(recipe: string): Observable<{ success: boolean; recipe: MyServiceRecipe }> {
    return this.http.put<{ success: boolean; recipe: MyServiceRecipe }>(`${this.base}/services/mine`, { recipe });
  }
  deleteMyRecipe(id: string): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(`${this.base}/services/mine/${encodeURIComponent(id)}`);
  }
  installMyRecipe(id: string): Observable<ServiceInstallResult> {
    return this.http.post<{ success: boolean; service: InstalledService }>(`${this.base}/services/mine/${encodeURIComponent(id)}/install`, {});
  }
  getServiceUpdate(id: string): Observable<ServiceUpdatePreview> {
    return this.http.get<ServiceUpdatePreview>(`${this.base}/services/${encodeURIComponent(id)}/update`);
  }
  updateService(id: string): Observable<ServiceInstallResult> {
    return this.http.post<ServiceInstallResult>(`${this.base}/services/${encodeURIComponent(id)}/update`, {});
  }
  serviceAction(id: string, action: 'start' | 'stop'): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/services/${encodeURIComponent(id)}/${action}`, {});
  }
  /** The secrets HydraOps generated for a service, for the user to copy (a password its page asks for). */
  getServiceSecrets(id: string): Observable<{ secrets: Record<string, string> }> {
    return this.http.post<{ secrets: Record<string, string> }>(`${this.base}/services/${encodeURIComponent(id)}/secrets`, {});
  }
  getServiceLogs(id: string): Observable<{ logs: string }> {
    return this.http.get<{ logs: string }>(`${this.base}/services/${encodeURIComponent(id)}/logs`);
  }
  uninstallService(id: string, dropData: boolean): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(`${this.base}/services/${encodeURIComponent(id)}${dropData ? '?data=1' : ''}`);
  }
  getHeldPreview(id: string): Observable<HeldPreview> {
    return this.http.get<HeldPreview>(`${this.base}/security/actions/${id}/preview`);
  }

  approveHeldAction(id: string, scope: 'call' | 'task' = 'call'): Observable<{ action: HeldAction }> {
    return this.http.post<{ action: HeldAction }>(`${this.base}/security/actions/${id}/approve`, { scope });
  }

  /** The user's answer to the question an approved call waits on: one of its options. */
  answerHeldAction(id: string, choice: string): Observable<{ action: HeldAction }> {
    return this.http.post<{ action: HeldAction }>(`${this.base}/security/actions/${id}/approve`, { choice });
  }

  rejectHeldAction(id: string): Observable<{ action: HeldAction }> {
    return this.http.post<{ action: HeldAction }>(`${this.base}/security/actions/${id}/reject`, {});
  }

  getSecurityEvents(limit = 50): Observable<{ events: SecurityEvent[] }> {
    return this.http.get<{ events: SecurityEvent[] }>(`${this.base}/security/events`, { params: { limit } });
  }

  getHeldActions(): Observable<{ actions: HeldAction[] }> {
    return this.http.get<{ actions: HeldAction[] }>(`${this.base}/security/actions`);
  }

  // Whether the API listens on the network; the token only comes back to this computer.
  getNetworkAccess(): Observable<{ open: boolean; host: string; port: number; token?: string }> {
    return this.http.get<{ open: boolean; host: string; port: number; token?: string }>(`${this.base}/system/network-access`);
  }

  getSecurityMode(): Observable<{ mode: 'ask' | 'trusted' | 'off' }> {
    return this.http.get<{ mode: 'ask' | 'trusted' | 'off' }>(`${this.base}/security/mode`);
  }

  setSecurityMode(mode: 'ask' | 'trusted' | 'off'): Observable<{ mode: string }> {
    return this.http.post<{ mode: string }>(`${this.base}/security/mode`, { mode });
  }

  deleteTask(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/tasks/${id}`);
  }

  /** An edited message: the task gets the new text if it is still queued, or is replaced by a new one. */
  resendTask(id: string, prompt: string): Observable<Task & { resent: boolean }> {
    return this.http.post<Task & { resent: boolean }>(`${this.base}/tasks/${id}/resend`, { prompt });
  }

  // ── The shared calendar (Complementos → Calendar) ──
  listCalendar(from: string, to: string, all = true): Observable<{ entries: CalendarEntry[]; from: string; to: string; timezone: string }> {
    return this.http.get<{ entries: CalendarEntry[]; from: string; to: string; timezone: string }>(`${this.base}/calendar`, { params: { from, to, ...(all ? { all: '1' } : {}) } });
  }
  addCalendarEntry(body: CalendarEntryInput): Observable<{ entry: CalendarEntry; warning?: string }> {
    return this.http.post<{ entry: CalendarEntry; warning?: string }>(`${this.base}/calendar`, body);
  }
  updateCalendarEntry(id: string, body: Partial<CalendarEntryInput>): Observable<{ entry: CalendarEntry }> {
    return this.http.patch<{ entry: CalendarEntry }>(`${this.base}/calendar/${id}`, body);
  }
  removeCalendarEntry(id: string): Observable<{ entry: CalendarEntry }> {
    return this.http.delete<{ entry: CalendarEntry }>(`${this.base}/calendar/${id}`, { body: {} });
  }
  getCalendarSettings(): Observable<{ timezone: string; system: string }> {
    return this.http.get<{ timezone: string; system: string }>(`${this.base}/calendar/settings`);
  }
  saveCalendarSettings(timezone: string): Observable<{ timezone: string; system: string }> {
    return this.http.post<{ timezone: string; system: string }>(`${this.base}/calendar/settings`, { timezone });
  }
  getTimezones(): Observable<{ timezones: string[]; system: string }> {
    return this.http.get<{ timezones: string[]; system: string }>(`${this.base}/calendar/timezones`);
  }

  // ── Config ──
  getConfig(): Observable<AppConfig> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<AppConfig>(`${this.base}/config`, { params });
  }

  getModels(): Observable<ModelOption[]> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<ModelOption[]>(`${this.base}/config/models`, { params });
  }

  // Model discovery asks every configured provider and takes seconds, so
  // views that only need names (the chat footer) share one result per
  // session. Views that change keys keep calling getModels() for a fresh list.
  private modelsShared?: Observable<ModelOption[]>;
  getModelsShared(): Observable<ModelOption[]> {
    this.modelsShared ??= this.getModels().pipe(shareReplay(1));
    return this.modelsShared;
  }

  saveConfig(config: Partial<AppConfig>): Observable<void> {
    return this.http.post<void>(`${this.base}/config`, config);
  }

  // ── LM Studio ──
  getLmStudio(): Observable<LmStudioState> {
    return this.http.get<LmStudioState>(`${this.base}/lmstudio`);
  }

  /** Makes it the model in use: the one in memory is unloaded and this one loaded. Answers when it is loaded, which can take minutes. */
  setLmStudioModel(key: string, reload = false): Observable<{ ok: boolean; active: string }> {
    return this.http.post<{ ok: boolean; active: string }>(`${this.base}/lmstudio/model`, reload ? { key, reload } : { key });
  }

  // ── The ChatGPT plan (Sign in with ChatGPT) ──
  getChatGPT(): Observable<ChatGPTStatus> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<ChatGPTStatus>(`${this.base}/config/chatgpt`, { params });
  }

  /** Finishes a sign-in with the address ChatGPT sent the browser to (a browser on another computer). */
  chatgptCallback(url: string): Observable<{ ok?: boolean }> {
    return this.http.post<{ ok?: boolean }>(`${this.base}/config/chatgpt/callback`, { url });
  }

  chatgptAction(action: 'signin' | 'cancel' | 'signout' | 'models'): Observable<{ url?: string; expiresAt?: string; ok?: boolean }> {
    return this.http.post<{ url?: string; expiresAt?: string; ok?: boolean }>(`${this.base}/config/chatgpt/${action}`, {});
  }

  // ── Crons ──
  getCrons(): Observable<CronJob[]> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<CronJob[]>(`${this.base}/crons`, { params });
  }

  createCron(cron: Partial<CronJob>): Observable<CronJob> {
    return this.http.post<CronJob>(`${this.base}/crons`, cron);
  }

  updateCron(id: string, cron: Partial<CronJob>): Observable<CronJob> {
    return this.http.put<CronJob>(`${this.base}/crons/${id}`, cron);
  }

  toggleCron(id: string): Observable<void> {
    return this.http.patch<void>(`${this.base}/crons/${id}/toggle`, {});
  }

  deleteCron(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/crons/${id}`);
  }

  // ── Workers ──
  getWorkers(): Observable<Worker[]> {
    return this.http.get<Worker[]>(`${this.base}/workers`);
  }

  createWorker(name: string): Observable<Worker> {
    return this.http.post<Worker>(`${this.base}/workers`, { name });
  }

  getWorkerLogs(id: string): Observable<string> {
    return this.http.get(`${this.base}/workers/${id}/logs`, { responseType: 'text' });
  }

  // ── Stats ──
  getStats(): Observable<StatsData> {
    return this.http.get<StatsData>(`${this.base}/stats`);
  }

  // Per-agent tools: granted (from tools.md via the gate) + real usage.
  getAgentTools(agentId: string, days = 7): Observable<AgentToolsReport> {
    return this.http.get<AgentToolsReport>(`${this.base}/agents/${agentId}/tools`, { params: { days: String(days) } });
  }

  // Global tool usage for the Stats view.
  getToolUsage(days = 7): Observable<ToolUsageReport> {
    return this.http.get<ToolUsageReport>(`${this.base}/system/tool-usage`, { params: { days: String(days) } });
  }

  // ── MCP ──
  getMcpConfig(): Observable<McpConfig> {
    return this.http.get<McpConfig>(`${this.base}/system/mcp`);
  }

  saveMcpConfig(config: McpConfig): Observable<void> {
    return this.http.post<void>(`${this.base}/system/mcp`, config);
  }

  getMcpStatus(): Observable<McpStatusResponse> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<McpStatusResponse>(`${this.base}/system/mcp/status`, { params });
  }

  // ── Native addons ──
  getNativeAddons(): Observable<{ addons: NativeAddon[]; problems?: AddonProblem[]; packages?: AddonPackage[] }> {
    return this.http.get<{ addons: NativeAddon[]; problems?: AddonProblem[]; packages?: AddonPackage[] }>(`${this.base}/system/addons`);
  }

  getAddonsCatalog(refresh = false): Observable<{ source: string; addons: CatalogAddon[] }> {
    return this.http.get<{ source: string; addons: CatalogAddon[] }>(`${this.base}/addons/catalog${refresh ? '?refresh=1' : ''}`);
  }

  previewCatalogAddon(name: string): Observable<AddonPreview> {
    return this.http.get<AddonPreview>(`${this.base}/addons/catalog/${encodeURIComponent(name)}`);
  }

  /** Installs or updates a catalog add-on. `replace` also drops the edits the user made to its files. */
  installCatalogAddon(name: string, digest: string, replace = false): Observable<{ success: boolean; version: string; updated: boolean; switchedOff: boolean }> {
    return this.http.post<{ success: boolean; version: string; updated: boolean; switchedOff: boolean }>(`${this.base}/addons/catalog/${encodeURIComponent(name)}/install`, { digest, replace });
  }

  previewGitHubAddons(url: string): Observable<GitHubAddonRepo> {
    return this.http.post<GitHubAddonRepo>(`${this.base}/addons/github/preview`, { url });
  }

  /** One add-on of a repository in full, at one commit. */
  readGitHubAddon(url: string, commit?: string): Observable<AddonPreview> {
    return this.http.post<AddonPreview>(`${this.base}/addons/github/read`, { url, commit });
  }

  /** Installs or updates an add-on from GitHub, at the commit and with the files its preview showed. */
  installGitHubAddon(url: string, commit: string, digest: string, replace = false): Observable<{ success: boolean; version: string; updated: boolean; switchedOff: boolean }> {
    return this.http.post<{ success: boolean; version: string; updated: boolean; switchedOff: boolean }>(`${this.base}/addons/github/install`, { url, commit, digest, replace });
  }

  /** Asks GitHub whether an installed add-on's folder moved on since it was installed. */
  checkGitHubAddon(folder: string): Observable<{ updateAvailable: boolean; commit: string; url?: string; version?: string }> {
    return this.http.post<{ updateAvailable: boolean; commit: string; url?: string; version?: string }>(`${this.base}/addons/github/check/${encodeURIComponent(folder)}`, {});
  }

  /** Reads my_addons again, in the app and in every worker, without restarting. */
  reloadAddons(): Observable<{ reloaded: string[]; removed: string[]; unchanged: number; problems: number }> {
    return this.http.post<{ reloaded: string[]; removed: string[]; unchanged: number; problems: number }>(`${this.base}/system/addons/reload`, {});
  }

  /** Removes one of the user's add-ons: its folder in my_addons. Its tools are switched off at once. */
  runAddonAction(folder: string, action: string): Observable<AddonActionResult> {
    return this.http.post<AddonActionResult>(`${this.base}/system/addons/${encodeURIComponent(folder)}/actions/${encodeURIComponent(action)}`, {});
  }

  /** A ticket for an add-on's page: the address its sandboxed frame loads. */
  addonPage(folder: string): Observable<{ title: string; url: string }> {
    return this.http.get<{ title: string; url: string }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/page`);
  }

  /** A call an add-on's page asked for: one of its own tools, with the page's arguments. */
  addonPageCall(folder: string, tool: string, args: unknown): Observable<{ ok: boolean; text: string; files: ResultFile[]; ms: number }> {
    return this.http.post<{ ok: boolean; text: string; files: ResultFile[]; ms: number }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/page/call`, { tool, args });
  }

  removeAddon(folder: string): Observable<{ success: boolean; tools: string[] }> {
    return this.http.delete<{ success: boolean; tools: string[] }>(`${this.base}/system/addons/${encodeURIComponent(folder)}`);
  }

  /** Saves one key of a connection in the key store (an empty value removes it). */
  /** Switches one of the user's add-ons on or off as a whole: its tools, its connection and its skills. */
  switchAddon(folder: string, on: boolean): Observable<{ success: boolean; on: boolean }> {
    return this.http.post<{ success: boolean; on: boolean }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/switch`, { on });
  }

  /** Saves (or, with an empty value, removes) the key of a service an add-on's code calls. */
  setAddonServiceSecret(folder: string, service: string, name: string, value: string, url?: string): Observable<{ success: boolean; services: AddonServiceStatus[] }> {
    // `url` is the address the card showed: the key is refused if the service is no longer there.
    return this.http.put<{ success: boolean; services: AddonServiceStatus[] }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/services/${encodeURIComponent(service)}/secret`, { name, value, ...(url ? { url } : {}) });
  }

  /** Sets the address of a service the user runs themselves; an empty one goes back to the add-on's own. */
  setAddonServiceUrl(folder: string, service: string, url: string): Observable<{ success: boolean; services: AddonServiceStatus[] }> {
    return this.http.put<{ success: boolean; services: AddonServiceStatus[] }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/services/${encodeURIComponent(service)}/url`, { url });
  }

  setAddonSettings(folder: string, values: Record<string, unknown>): Observable<{ success: boolean; settings?: AddonSettingStatus[]; settingsMissing?: string[] }> {
    return this.http.put<{ success: boolean; settings?: AddonSettingStatus[]; settingsMissing?: string[] }>(`${this.base}/system/addons/${encodeURIComponent(folder)}/settings`, { values });
  }

  // ── A connection the user signs in to with an account ──
  getConnectionSignIn(server: string): Observable<ConnectionSignIn> {
    const params = new HttpParams().set('t', Date.now().toString());
    return this.http.get<ConnectionSignIn>(`${this.base}/connections/${encodeURIComponent(server)}/signin`, { params });
  }
  /** The user saw the hosts of that attempt and went on. */
  confirmConnectionSignIn(server: string, attempt: string): Observable<{ ok?: boolean }> {
    return this.http.post<{ ok?: boolean }>(`${this.base}/connections/${encodeURIComponent(server)}/signin/confirm`, { attempt });
  }
  connectionSignInAction(server: string, action: 'start' | 'cancel' | 'signout'): Observable<{ url?: string; expiresAt?: string; ok?: boolean; confirmHosts?: boolean }> {
    return this.http.post<{ url?: string; expiresAt?: string; ok?: boolean; confirmHosts?: boolean }>(`${this.base}/connections/${encodeURIComponent(server)}/signin/${action}`, {});
  }
  /** Finishes a sign-in with the address the service sent the browser to (a browser on another computer). */
  connectionSignInCallback(server: string, url: string): Observable<{ ok?: boolean }> {
    return this.http.post<{ ok?: boolean }>(`${this.base}/connections/${encodeURIComponent(server)}/signin/callback`, { url });
  }

  setConnectionSecret(server: string, name: string, value: string): Observable<{ success: boolean; secrets: ConnectionSecret[] }> {
    return this.http.put<{ success: boolean; secrets: ConnectionSecret[] }>(`${this.base}/connections/${encodeURIComponent(server)}/secrets`, { name, value });
  }

  saveNativeAddons(state: Record<string, boolean>): Observable<void> {
    return this.http.post<void>(`${this.base}/system/addons`, state);
  }

  // ── Integrations (Herramientas) ──
  // ── X ──
  getXIntegration(): Observable<XIntegration> {
    return this.http.get<XIntegration>(`${this.base}/system/integrations/x`);
  }

  /** The switch and the agents allowed per account. */
  saveXIntegration(cfg: { enabled?: boolean; taskReadBudgetUsd?: number; accounts?: { id: string; agents?: string[]; premium?: boolean; monthlyCapUsd?: number | null; listen?: { mentions?: boolean; dms?: boolean; agent?: string; intervalMinutes?: number; dmIntervalMinutes?: number } }[] }): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x`, cfg);
  }

  /** The X app's credentials: they go to the key store, never to the database. */
  saveXApp(clientId: string, clientSecret: string, redirectUri: string): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x/app`, { clientId, clientSecret, redirectUri });
  }

  /** Starts connecting one more account: the link to open in a browser signed in as that account. */
  connectXAccount(grants: XGrant[]): Observable<{ url: string; expiresAt: string; grants: XGrant[] }> {
    return this.http.post<{ url: string; expiresAt: string; grants: XGrant[] }>(`${this.base}/system/integrations/x/connect`, { grants });
  }

  /** Checks one account's mentions right now. */
  checkXMentions(id: string): Observable<XIntegration & { checked?: { id: string; newTasks: number; newDms: number } }> {
    return this.http.post<XIntegration & { checked?: { id: string; newTasks: number; newDms: number } }>(`${this.base}/system/integrations/x/listen/check`, { id });
  }

  /** What a connected account may be used for; 409 scopes_missing when a grant needs a new sign-in. */
  setXGrants(id: string, grants: XGrant[]): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x/grants`, { id, grants });
  }

  /** The address X sent the browser to, pasted by hand (when the callback could not reach this computer). */
  finishXConnect(url: string): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x/finish`, { url });
  }

  cancelXConnect(): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x/cancel`, {});
  }

  /** The Google OAuth client was saved in one of the cards that share it: the other one asks again. */
  readonly googleClientSaved = new Subject<void>();

  // ── Google Drive ──
  getDriveIntegration(): Observable<DriveIntegration> {
    return this.http.get<DriveIntegration>(`${this.base}/system/integrations/drive`);
  }
  saveDriveIntegration(cfg: { enabled?: boolean; accounts?: { id: string; agents: string[] }[] }): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive`, cfg);
  }
  /** The Google OAuth client, for Gmail and Drive alike: straight to the key store. */
  saveDriveApp(clientId: string, clientSecret: string): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/app`, { clientId, clientSecret }).pipe(tap(() => this.googleClientSaved.next()));
  }
  /** Starts a sign-in at a level: a new account, or the one of `id` again. */
  connectDriveAccount(level: DriveLevel, id?: string): Observable<{ url: string; expiresAt: string; level: DriveLevel }> {
    return this.http.post<{ url: string; expiresAt: string; level: DriveLevel }>(`${this.base}/system/integrations/drive/connect`, { level, id });
  }
  finishDriveConnect(url: string): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/finish`, { url });
  }
  cancelDriveConnect(): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/cancel`, {});
  }
  checkDriveAccount(id: string): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/check`, { id });
  }
  /** Installs Google's gwscli (a download from Google), asks whether there is a newer one, or removes it. */
  driveGwscli(action: 'install' | 'check' | 'remove'): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/gwscli`, { action });
  }
  disconnectDriveAccount(id: string): Observable<DriveIntegration> {
    return this.http.post<DriveIntegration>(`${this.base}/system/integrations/drive/disconnect`, { id });
  }

  // ── Gmail ──
  /** Looks for one account's new mail now; `checked` says how many messages became tasks. */
  checkGmailMail(id: string): Observable<GmailIntegration & { checked?: { id: string; newTasks: number } }> {
    return this.http.post<GmailIntegration & { checked?: { id: string; newTasks: number } }>(`${this.base}/system/integrations/gmail/listen/check`, { id });
  }
  getGmailIntegration(): Observable<GmailIntegration> {
    return this.http.get<GmailIntegration>(`${this.base}/system/integrations/gmail`);
  }
  saveGmailIntegration(cfg: { enabled?: boolean; accounts?: { id: string; agents?: string[]; listen?: Partial<GmailListen> | null }[] }): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail`, cfg);
  }
  /** The OAuth client's id and secret go straight to the key store; an empty secret keeps the stored one. */
  saveGmailApp(clientId: string, clientSecret: string): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail/app`, { clientId, clientSecret }).pipe(tap(() => this.googleClientSaved.next()));
  }
  /** Starts the sign-in of one more account for the given grants: the link to open in a browser. */
  connectGmailAccount(grants: GmailGrant[]): Observable<{ url: string; expiresAt: string; grants: GmailGrant[] }> {
    return this.http.post<{ url: string; expiresAt: string; grants: GmailGrant[] }>(`${this.base}/system/integrations/gmail/connect`, { grants });
  }
  setGmailGrants(id: string, grants: GmailGrant[]): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail/grants`, { id, grants });
  }
  finishGmailConnect(url: string): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail/finish`, { url });
  }
  cancelGmailConnect(): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail/cancel`, {});
  }
  disconnectGmailAccount(id: string): Observable<GmailIntegration> {
    return this.http.post<GmailIntegration>(`${this.base}/system/integrations/gmail/disconnect`, { id });
  }

  disconnectXAccount(id: string): Observable<XIntegration> {
    return this.http.post<XIntegration>(`${this.base}/system/integrations/x/disconnect`, { id });
  }

  getTelegramIntegration(): Observable<TelegramIntegration> {
    return this.http.get<TelegramIntegration>(`${this.base}/system/integrations/telegram`);
  }

  saveTelegramIntegration(cfg: Partial<TelegramIntegration>): Observable<void> {
    return this.http.post<void>(`${this.base}/system/integrations/telegram`, cfg);
  }

  getGitHubIntegration(): Observable<GitHubIntegration> {
    return this.http.get<GitHubIntegration>(`${this.base}/system/integrations/github`);
  }

  saveGitHubIntegration(cfg: Partial<GitHubIntegration>): Observable<void> {
    return this.http.post<void>(`${this.base}/system/integrations/github`, cfg);
  }

  /** One more GitHub key, empty. */
  addGitHubKey(): Observable<{ id: string; keys: GitHubKey[] }> {
    return this.http.post<{ id: string; keys: GitHubKey[] }>(`${this.base}/system/integrations/github/keys`, {});
  }

  /** A key's token (it goes to the key store and nowhere else) and whether it only reads. `tokenValid` false: GitHub did not accept it. */
  saveGitHubKey(id: string, change: { token?: string; readOnly?: boolean }): Observable<{ tokenValid?: boolean; keys: GitHubKey[] }> {
    return this.http.put<{ tokenValid?: boolean; keys: GitHubKey[] }>(`${this.base}/system/integrations/github/keys/${encodeURIComponent(id)}`, change);
  }

  removeGitHubKey(id: string): Observable<{ keys: GitHubKey[] }> {
    return this.http.delete<{ keys: GitHubKey[] }>(`${this.base}/system/integrations/github/keys/${encodeURIComponent(id)}`);
  }

  // ── Projects ──
  getProjects(): Observable<{ projects: Project[]; git: string | null }> {
    return this.http.get<{ projects: Project[]; git: string | null }>(`${this.base}/projects`);
  }

  /** A folder the server refuses comes back in the error (`error`, and `reason` for the folder). */
  createProject(p: { name: string; folder: string; agentId: string; agentMemory?: boolean }): Observable<{ project: Project }> {
    return this.http.post<{ project: Project }>(`${this.base}/projects`, p);
  }

  getProject(id: string): Observable<ProjectDetail> {
    return this.http.get<ProjectDetail>(`${this.base}/projects/${id}`);
  }

  updateProject(id: string, p: { name?: string; agentId?: string; agentMemory?: boolean; telegramApprovals?: boolean; serverSecrets?: string[]; commitAuthor?: { source: 'git' } | { source: 'key'; key: string } | { source: 'custom'; name: string; email: string } }): Observable<{ project: Project }> {
    return this.http.patch<{ project: Project }>(`${this.base}/projects/${id}`, p);
  }

  /** With changes still pending the server answers 409 `pending_changes` unless `discard` is set. */
  deleteProject(id: string, discard = false): Observable<{ success: boolean; leftover?: string | null }> {
    return this.http.delete<{ success: boolean; leftover?: string | null }>(`${this.base}/projects/${id}`, discard ? { params: new HttpParams().set('discard', '1') } : {});
  }

  getProjectTree(id: string): Observable<{ files: string[]; total: number; roots: string[] }> {
    return this.http.get<{ files: string[]; total: number; roots: string[] }>(`${this.base}/projects/${id}/tree`);
  }

  /** A file that cannot be opened comes back as an error with its reason (`error`: binary, too_large, credentials…). */
  getProjectFile(id: string, path: string): Observable<ProjectFile> {
    return this.http.get<ProjectFile>(`${this.base}/projects/${id}/file`, { params: new HttpParams().set('path', path) });
  }

  /** 409 `changed`: the file is no longer the one that was opened; 409 `agent_working`: the agent is at work. */
  saveProjectFile(id: string, path: string, content: string, baseHash: string): Observable<{ success: boolean; hash: string }> {
    return this.http.put<{ success: boolean; hash: string }>(`${this.base}/projects/${id}/file`, { path, content, baseHash });
  }

  getProjectDiff(id: string, path: string): Observable<{ diff: string; cut: boolean }> {
    return this.http.get<{ diff: string; cut: boolean }>(`${this.base}/projects/${id}/changes`, { params: new HttpParams().set('path', path) });
  }

  acceptProjectChanges(id: string, message: string): Observable<{ results: ProjectAcceptResult[]; changes: ProjectChange[] }> {
    return this.http.post<{ results: ProjectAcceptResult[]; changes: ProjectChange[] }>(`${this.base}/projects/${id}/accept`, { message });
  }

  /** The last lines a server of the project printed. */
  projectServerLog(id: string, name: string, lines = 120): Observable<{ text: string; cut: boolean }> {
    return this.http.get<{ text: string; cut: boolean }>(`${this.base}/projects/${id}/servers/${encodeURIComponent(name)}/log`, { params: { lines } });
  }

  stopProjectServer(id: string, name: string): Observable<{ server: ProjectServer; servers: ProjectServer[] }> {
    return this.http.post<{ server: ProjectServer; servers: ProjectServer[] }>(`${this.base}/projects/${id}/servers/${encodeURIComponent(name)}/stop`, {});
  }

  discardProjectChanges(id: string, paths?: string[]): Observable<{ discarded: number; changes: ProjectChange[] }> {
    return this.http.post<{ discarded: number; changes: ProjectChange[] }>(`${this.base}/projects/${id}/discard`, paths?.length ? { paths } : {});
  }

  getProjectInstructions(id: string): Observable<{ file: string; text: string; state: 'none' | 'accepted' | 'pending'; maxBytes?: number }> {
    return this.http.get<{ file: string; text: string; state: 'none' | 'accepted' | 'pending'; maxBytes?: number }>(`${this.base}/projects/${id}/instructions`);
  }

  saveProjectInstructions(id: string, content: string): Observable<{ success: boolean; state?: 'none' | 'accepted' }> {
    return this.http.put<{ success: boolean; state?: 'none' | 'accepted' }>(`${this.base}/projects/${id}/instructions`, { content });
  }

  acceptProjectInstructions(id: string): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/projects/${id}/instructions/accept`, {});
  }

  getProjectMemory(id: string): Observable<{ file: string; text: string }> {
    return this.http.get<{ file: string; text: string }>(`${this.base}/projects/${id}/memory`);
  }

  initProjectRepository(id: string, commitAll: boolean, gitignore: boolean): Observable<{ success: boolean; gitignore?: string[] }> {
    return this.http.post<{ success: boolean; gitignore?: string[] }>(`${this.base}/projects/${id}/init`, { commitAll, gitignore });
  }

  /** What making the project's folder a repository would do: the first commit's size and the .gitignore offered. */
  getProjectInitPreview(id: string): Observable<ProjectInitPreview> {
    return this.http.get<ProjectInitPreview>(`${this.base}/projects/${id}/init-preview`);
  }

  getGitIntegration(): Observable<GitIntegration> {
    return this.http.get<GitIntegration>(`${this.base}/system/integrations/git`);
  }

  saveGitIntegration(cfg: { enabled: boolean }): Observable<void> {
    return this.http.post<void>(`${this.base}/system/integrations/git`, cfg);
  }

  /** The folders Git may work in. A folder the server refuses comes back in the error, with the reason. */
  saveGitFolders(folders: string[]): Observable<{ success: boolean; folders: string[]; folderStates?: GitFolderState[] }> {
    return this.http.post<{ success: boolean; folders: string[]; folderStates?: GitFolderState[] }>(`${this.base}/system/integrations/git/folders`, { folders });
  }

  getCivitaiIntegration(): Observable<CivitaiIntegration> {
    return this.http.get<CivitaiIntegration>(`${this.base}/system/integrations/civitai`);
  }

  saveCivitaiIntegration(cfg: Partial<CivitaiIntegration>): Observable<void> {
    return this.http.post<void>(`${this.base}/system/integrations/civitai`, cfg);
  }

  setCivitaiAdult(allow: boolean): Observable<{ success: boolean; allowAdult: boolean }> {
    return this.http.post<{ success: boolean; allowAdult: boolean }>(`${this.base}/system/integrations/civitai/adult`, { allow });
  }

  getHuggingFaceIntegration(): Observable<HuggingFaceIntegration> {
    return this.http.get<HuggingFaceIntegration>(`${this.base}/system/integrations/huggingface`);
  }

  saveHuggingFaceIntegration(cfg: Partial<HuggingFaceIntegration>): Observable<void> {
    return this.http.post<void>(`${this.base}/system/integrations/huggingface`, cfg);
  }

  // ── Connections ──
  getConnections(): Observable<{ servers: ConnectionServer[] }> {
    return this.http.get<{ servers: ConnectionServer[] }>(`${this.base}/connections`);
  }

  getConnectionsCatalog(refresh = false): Observable<{ source: string; presets: CatalogConnection[] }> {
    return this.http.get<{ source: string; presets: CatalogConnection[] }>(`${this.base}/connections/catalog${refresh ? '?refresh=1' : ''}`);
  }

  previewConnection(name: string): Observable<ConnectionPreview> {
    return this.http.get<ConnectionPreview>(`${this.base}/connections/catalog/${encodeURIComponent(name)}`);
  }

  installConnection(name: string, replace = false): Observable<{ success: boolean; server: string; version: string; launcherFound: boolean | null }> {
    return this.http.post<{ success: boolean; server: string; version: string; launcherFound: boolean | null }>(
      `${this.base}/connections/catalog/${encodeURIComponent(name)}/install`, { replace });
  }

  removeConnection(server: string): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(`${this.base}/connections/${encodeURIComponent(server)}`);
  }

  /** Sets the values of the variables a catalog connection ships; the worker restarts it with them. */
  setConnectionEnv(server: string, env: Record<string, string>): Observable<{ success: boolean; env: Record<string, string>; cwd: ResolvedCwd }> {
    return this.http.put<{ success: boolean; env: Record<string, string>; cwd: ResolvedCwd }>(`${this.base}/connections/${encodeURIComponent(server)}/env`, { env });
  }

  /** Restarts a connection now, through the worker that runs it. */
  reconnectConnection(server: string): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/connections/${encodeURIComponent(server)}/reconnect`, {});
  }

  // ── Skills ──
  getSkills(): Observable<SkillsState> {
    return this.http.get<SkillsState>(`${this.base}/skills`);
  }

  setSkillsEnabled(enabled: boolean): Observable<void> {
    return this.http.post<void>(`${this.base}/skills/enabled`, { enabled });
  }

  getSkillsCatalog(refresh = false): Observable<{ source: string; skills: CatalogSkill[] }> {
    return this.http.get<{ source: string; skills: CatalogSkill[] }>(`${this.base}/skills/catalog${refresh ? '?refresh=1' : ''}`);
  }

  previewCatalogSkill(name: string): Observable<SkillPreview> {
    return this.http.get<SkillPreview>(`${this.base}/skills/catalog/${encodeURIComponent(name)}`);
  }

  installCatalogSkill(name: string): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.base}/skills/catalog/${encodeURIComponent(name)}/install`, {});
  }

  previewInstalledSkill(name: string): Observable<SkillPreview> {
    return this.http.get<SkillPreview>(`${this.base}/skills/installed/${encodeURIComponent(name)}`);
  }

  deleteSkill(name: string): Observable<{ success: boolean }> {
    return this.http.delete<{ success: boolean }>(`${this.base}/skills/installed/${encodeURIComponent(name)}`);
  }

  // ── Skills from GitHub ──
  /** Every skill folder under an address: a repository, one of its folders, or a SKILL.md. */
  previewGitHubSkills(url: string): Observable<GitHubRepoPreview> {
    return this.http.get<GitHubRepoPreview>(`${this.base}/skills/github/preview`, { params: { url } });
  }

  /** One skill folder in full (its files as text, the safety scan), at the previewed commit. */
  getGitHubSkill(url: string, commit?: string): Observable<GitHubSkillDetail> {
    return this.http.get<GitHubSkillDetail>(`${this.base}/skills/github/skill`, { params: commit ? { url, commit } : { url } });
  }

  /** Installs the chosen folders (`paths`) of the repository at `url`, or the one skill the address names. */
  installGitHubSkills(url: string, opts: { paths?: string[]; commit?: string; replace?: boolean } = {}): Observable<GitHubInstallResult> {
    return this.http.post<GitHubInstallResult>(`${this.base}/skills/github/install`, { url, ...opts });
  }

  /** Reads the skill's origin folder again and replaces the installed copy when the repository moved on. */
  updateAllGitHubSkills(): Observable<{ results: { name: string; ok: boolean; error?: string; message?: string }[] }> {
    return this.http.post<{ results: { name: string; ok: boolean; error?: string; message?: string }[] }>(`${this.base}/skills/github/update-all`, {});
  }
  /** `reviewed`: the commit whose findings the user has read. */
  updateGitHubSkill(name: string, reviewed?: string): Observable<{ updated: boolean; commit: string }> {
    return this.http.post<{ updated: boolean; commit: string }>(`${this.base}/skills/github/update`, { name, ...(reviewed ? { reviewed } : {}) });
  }

  // ── User ──
  getUser(): Observable<UserProfile> {
    return this.http.get<UserProfile>(`${this.base}/user`);
  }

  saveUser(profile: Partial<UserProfile>): Observable<UserProfile> {
    return this.http.post<UserProfile>(`${this.base}/user`, profile);
  }

  uploadUserAvatar(file: File): Observable<{ success: boolean; avatarUrl: string }> {
    const form = new FormData();
    form.append('avatar', file);
    return this.http.post<{ success: boolean; avatarUrl: string }>(`${this.base}/user/avatar`, form);
  }

  /** The same upload, saying how much has gone as it goes: `sent` (0 to 1), then `done`. Unsubscribing stops it. */
  uploadChatFileWithProgress(file: File): Observable<{ sent: number; done?: ChatAttachment }> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<ChatAttachment>(`${this.base}/upload`, form, { reportProgress: true, observe: 'events' }).pipe(
      filter(e => e.type === HttpEventType.UploadProgress || e.type === HttpEventType.Response),
      map(e => e.type === HttpEventType.Response ? { sent: 1, done: e.body as ChatAttachment } : { sent: e.type === HttpEventType.UploadProgress && e.total ? e.loaded / e.total : 0 }),
    );
  }

  /** The largest file the clip takes, as the server has it. */
  getUploadLimits(): Observable<{ maxBytes: number }> {
    return this.http.get<{ maxBytes: number }>(`${this.base}/upload/limits`);
  }

  uploadChatFile(file: File): Observable<ChatAttachment> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<ChatAttachment>(`${this.base}/upload`, form);
  }

  // ── What's new ──
  getWhatsNew(opts: { since?: string; all?: boolean }): Observable<{ current: string | null; releases: ReleaseNotes[] }> {
    let params = new HttpParams();
    if (opts.since) params = params.set('since', opts.since);
    if (opts.all) params = params.set('all', '1');
    return this.http.get<{ current: string | null; releases: ReleaseNotes[] }>(`${this.base}/whats-new`, { params });
  }

  // ── 3D plugin ──
  // The Three.js bundle is served with the UI (ui/public/vendor/three); the
  // sandbox imports it from a blob, so the app fetches the text once.
  /** Sends a model shown in the chat to the user's Blender (a fixed import, run by a Blender connection; no model involved). */
  openInBlender(path: string): Observable<{ ok: true; objects: number; collection: string }> {
    return this.http.post<{ ok: true; objects: number; collection: string }>(`${this.base}/files/open-in-blender`, { path });
  }

  fetchThreeBundle(): Observable<string> {
    return this.http.get('/vendor/three/three.bundle.js', { responseType: 'text' });
  }

  generate3d(body: { prompt: string; model?: string; code?: string; error?: string; imagePath?: string; style?: string }): Observable<{ code: string; model: string }> {
    return this.http.post<{ code: string; model: string }>(`${this.base}/threed/generate`, body);
  }

  enhance3d(body: { prompt: string; model?: string; style?: string; imagePath?: string }): Observable<{ prompt: string; model: string }> {
    return this.http.post<{ prompt: string; model: string }>(`${this.base}/threed/enhance`, body);
  }

  list3dScenes(): Observable<ThreeDSceneSummary[]> {
    return this.http.get<ThreeDSceneSummary[]>(`${this.base}/threed/scenes`);
  }

  get3dScene(id: string): Observable<ThreeDScene> {
    return this.http.get<ThreeDScene>(`${this.base}/threed/scenes/${id}`);
  }

  save3dScene(id: string, scene: ThreeDScene): Observable<{ success: boolean; updatedAt: string }> {
    return this.http.put<{ success: boolean; updatedAt: string }>(`${this.base}/threed/scenes/${id}`, scene);
  }

  delete3dScene(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/threed/scenes/${id}`);
  }

  // ── Storage URL ──
  // Generated images/videos and attachments are served by the API's /storage
  // static mount at the ORIGIN root, not under /api — /api/storage/... falls
  // through to the SPA index (200 text/html) and the <img> silently breaks.
  storageUrl(path: string): string {
    return `${this.base.replace(/\/api$/, '')}/storage/${path}`;
  }
}
