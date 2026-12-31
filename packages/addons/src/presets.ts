/**
 * Connection presets: ready-made MCP server entries from the catalog (the public
 * HydraOps-Skills repository, `presets/<name>/preset.json`).
 *
 * A preset is configuration, not code: how to start a server somebody else publishes
 * (through uvx, npx or docker, or a remote URL), what it needs on this computer, and —
 * the part only a person who read the server can write — what each of its tools does
 * (`toolRisk`, see provenance.ts). Installing one writes an entry in the MCP config;
 * nothing of HydraOps is downloaded or run. The program's version is pinned inside the
 * preset, so it changes only when the user updates the preset.
 */
import { SECRET_NAME_RE, isConnectionHeaderName, isConnectionHeaderValue, secretRefsIn, signInScopeOf, type ConnectionSecretInfo } from '@hydraops/config';
import { isUploadHost } from './connection-links.js';
import { createHash } from 'node:crypto';
import { isMcpToolClass, type McpToolClass } from './provenance.js';

/**
 * What may start a catalog server. Anything else in `server.command` is refused. `unity` is
 * Unity's own CLI, a native program Unity publishes (it has no uvx or npx form).
 */
export const PRESET_LAUNCHERS = ['uvx', 'npx', 'docker', 'unity'] as const;
export type PresetLauncher = (typeof PRESET_LAUNCHERS)[number] | 'none';

export interface ConnectionPreset {
  name: string;
  /** Display name and the key of the MCP entry (its tools get this prefix, lower-cased). */
  title: string;
  description: string;
  version: string;
  author: string;
  homepage?: string;
  server: { command?: string; args?: string[]; cwd?: string; env?: Record<string, string>; url?: string; headers?: Record<string, string>; toolTimeoutSeconds?: number;
    /** A remote server the user signs in to with an account (see @hydraops/config isSignInRemote); `scope` when it asks for named permissions. */
    auth?: 'oauth'; scope?: string;
    /** The variable that is the folder of the project the program drives, and the file that tells such a folder (see projectFolderOf). */
    projectFolder?: ProjectFolderRule };
  /** The keys the connection takes, saved in the key store: each named as `{{secret:NAME}}` in a header (a connection reached by a URL) or in an argument or a variable (a program started here). */
  secrets?: ConnectionSecretInfo[];
  requires: { launcher: PresetLauncher; notes: string[]; setup: { run?: string; then?: string }[] };
  toolRisk: Record<string, McpToolClass>;
  /** The tools that give an address to upload a file to, and the hosts those addresses are on (see connection-links.ts). */
  uploadTools?: string[];
  uploadHosts?: string[];
  /** The line an agent's tools.md needs to get every tool of this connection. */
  toolsMd: string;
  tips: string[];
}

/**
 * A connection that drives the project open in a program (an editor, an engine) says which of
 * its variables is that project's folder, and the file that tells a folder is one. In the chat
 * of a HydraOps project whose folder has that file, the connection is started for that folder
 * (see project-connections.ts); everywhere else the variable is the user's, as before.
 */
export interface ProjectFolderRule { env: string; marker: string }

/** The marker an installed entry carries, to know where it came from and whether it was edited. */
export interface PresetMarker { name: string; version: string; hash: string }

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TITLE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
const VERSION_RE = /^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const TOOL_RE = /^[A-Za-z0-9_.-]{1,80}$/;
// No control characters, and nothing a shell would treat specially: arguments are passed
// as an array (no shell), this only keeps a catalog entry from looking like a command line.
const SAFE_ARG_RE = /^[^\x00-\x1f\x7f`$|&<>]{1,300}$/;
// A placeholder in an argument, filled in from the entry's env when the server starts
// (`--project-path {{UNITY_PROJECT}}`). See expandServerArgs.
const PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]{0,63})\}\}/g;

// A file inside the project's folder, by its relative path: plain names, no way out of the folder.
const MARKER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9_][A-Za-z0-9._-]{0,63}){0,5}$/;

/**
 * The project-folder rule of an entry (a catalog entry's `server`, or an installed one), or
 * null: only a program started here has one, its variable is one the entry defines, and its
 * marker is a relative path of plain names.
 */
export function projectFolderOf(entry: any): ProjectFolderRule | null {
  const rule = entry?.projectFolder;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null;
  if (typeof entry.command !== 'string' || !entry.command.trim()) return null;
  const { env, marker } = rule as Record<string, unknown>;
  if (typeof env !== 'string' || !ENV_KEY_RE.test(env) || typeof marker !== 'string' || !MARKER_RE.test(marker)) return null;
  if (!entry.env || typeof entry.env !== 'object' || !(env in entry.env)) return null;
  return { env, marker };
}

/** How many tools a preset may classify. A server of a large program publishes a few hundred. */
export const MAX_PRESET_TOOLS = 1000;

/** The limits of a connection's tool-call timeout; the minimum is the default. */
export const MIN_TOOL_TIMEOUT_SECONDS = 30;
export const MAX_TOOL_TIMEOUT_SECONDS = 3600;

export const isValidPresetName = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && NAME_RE.test(v);
const normServer = (v: string) => v.replace(/\s+/g, '_').toLowerCase();
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v: unknown, maxItems: number, maxLen: number) =>
  (Array.isArray(v) ? v.map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems) : []);

/** Validates a preset.json. Strict on what ends up in the MCP config, lenient on the prose. */
export function parsePreset(raw: unknown): { preset: ConnectionPreset } | { error: string } {
  const p = raw as any;
  if (!p || typeof p !== 'object') return { error: 'not an object' };
  if (!isValidPresetName(p.name)) return { error: 'invalid name' };
  if (typeof p.title !== 'string' || !TITLE_RE.test(p.title)) return { error: 'invalid title' };
  if (typeof p.version !== 'string' || !VERSION_RE.test(p.version)) return { error: 'invalid version' };
  const description = str(p.description, 500);
  if (!description) return { error: 'description is missing' };

  const srv = p.server;
  if (!srv || typeof srv !== 'object') return { error: 'server is missing' };
  const server: ConnectionPreset['server'] = {};
  let launcher: PresetLauncher;
  if (typeof srv.command === 'string') {
    if (!(PRESET_LAUNCHERS as readonly string[]).includes(srv.command)) return { error: `launcher "${srv.command}" is not allowed` };
    if (!Array.isArray(srv.args) || srv.args.length === 0 || srv.args.length > 24) return { error: 'server.args must be a list' };
    if (!srv.args.every((a: unknown) => typeof a === 'string' && SAFE_ARG_RE.test(a))) return { error: 'server.args has an unsafe value' };
    server.command = srv.command;
    server.args = [...srv.args];
    launcher = srv.command as PresetLauncher;
  } else if (typeof srv.url === 'string') {
    let u: URL;
    try { u = new URL(srv.url); } catch { return { error: 'server.url is not a URL' }; }
    if (u.protocol !== 'https:') return { error: 'server.url must be https' };
    server.url = u.href;
    launcher = 'none';
    if (srv.auth !== undefined) {
      if (srv.auth !== 'oauth') return { error: 'server.auth can only be "oauth"' };
      server.auth = 'oauth';
      if (srv.scope !== undefined) {
        if (!signInScopeOf({ scope: srv.scope })) return { error: 'server.scope must be a short list of words separated by one space' };
        server.scope = String(srv.scope).trim();
      }
    } else if (srv.scope !== undefined) return { error: 'server.scope needs server.auth' };
  } else {
    return { error: 'server needs a command or a url' };
  }
  // The folder the program starts in (a ComfyUI install, a project), usually a {{VAR}} the
  // user fills in after installing; only a local server has one.
  if (srv.cwd !== undefined) {
    if (!server.command) return { error: 'server.cwd needs a command' };
    if (typeof srv.cwd !== 'string' || !srv.cwd.trim() || !SAFE_ARG_RE.test(srv.cwd)) return { error: 'server.cwd is not valid' };
    server.cwd = srv.cwd.trim();
  }
  if (srv.env !== undefined) {
    if (!srv.env || typeof srv.env !== 'object' || Array.isArray(srv.env)) return { error: 'server.env must be a map' };
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(srv.env).slice(0, 24)) {
      // An empty value is a variable the user fills in after installing (a project folder).
      if (!ENV_KEY_RE.test(k) || typeof v !== 'string' || (v !== '' && !SAFE_ARG_RE.test(v))) return { error: `server.env.${k} is not valid` };
      env[k] = v;
    }
    if (Object.keys(env).length) server.env = env;
  }
  // Every placeholder an argument (or the working folder) carries must name a variable the
  // preset declares, so the user sees in the env what the command line needs.
  for (const arg of [...(server.args ?? []), ...(server.cwd ? [server.cwd] : [])]) {
    for (const m of arg.matchAll(PLACEHOLDER_RE)) {
      if (!(server.env && m[1] in server.env)) return { error: `server.args or server.cwd uses {{${m[1]}}}, which server.env does not define` };
    }
  }

  // A key is never written in a catalog entry: the entry names it as {{secret:NAME}}, in a
  // header for a connection reached by a URL, in an argument or a variable for a program
  // started here, and every name used must be declared in `secrets`.
  const secrets: ConnectionSecretInfo[] = [];
  if (p.secrets !== undefined) {
    if (!Array.isArray(p.secrets) || p.secrets.length > 6) return { error: 'secrets must be a short list' };
    for (const raw of p.secrets) {
      if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !SECRET_NAME_RE.test(raw.name)) return { error: 'a secret has no valid name' };
      if (secrets.some((x) => x.name === raw.name)) return { error: `secret ${raw.name} is declared twice` };
      const label = str(raw.label, 80);
      const helpUrl = str(raw.helpUrl, 300);
      if (helpUrl && !helpUrl.startsWith('https://')) return { error: `secrets.${raw.name}.helpUrl must be https` };
      secrets.push({ name: raw.name, ...(label ? { label } : {}), ...(helpUrl ? { helpUrl } : {}), ...(raw.optional === true ? { optional: true } : {}) });
    }
  }
  if (srv.headers !== undefined) {
    if (!server.url) return { error: 'server.headers need a server.url' };
    if (!srv.headers || typeof srv.headers !== 'object' || Array.isArray(srv.headers)) return { error: 'server.headers must be a map' };
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(srv.headers).slice(0, 12)) {
      if (!isConnectionHeaderName(k) || !isConnectionHeaderValue(v)) return { error: `server.headers.${k} is not valid` };
      for (const ref of secretRefsIn(v)) if (!secrets.some((x) => x.name === ref)) return { error: `server.headers.${k} uses {{secret:${ref}}}, which secrets does not declare` };
      // What authenticates is a key, and a key is never part of a catalog entry.
      if (server.auth && /^authorization$/i.test(k)) return { error: 'server.headers.Authorization cannot be set on a server the user signs in to' };
      if (/^(authorization|proxy-authorization|cookie)$/i.test(k) && !secretRefsIn(v).length) return { error: `server.headers.${k} must take its value from a secret` };
      headers[k] = v;
    }
    if (Object.keys(headers).length) server.headers = headers;
  }
  // The variable that is the project's folder: one of the entry's own, of a program started here.
  if (srv.projectFolder !== undefined) {
    const rule = projectFolderOf({ command: server.command, env: server.env, projectFolder: srv.projectFolder });
    if (!rule) return { error: 'server.projectFolder needs a command, an env variable the entry defines and a marker file given as a relative path' };
    server.projectFolder = rule;
  }
  // Where a key may be named: the headers of a remote entry, the arguments and variables of a local one.
  const carriers = server.url ? Object.values(server.headers ?? {}) : [...(server.args ?? []), ...Object.values(server.env ?? {})];
  for (const text of [...(server.args ?? []), ...Object.values(server.env ?? {}), ...(server.cwd ? [server.cwd] : [])]) {
    for (const ref of secretRefsIn(text)) {
      if (server.cwd && secretRefsIn(server.cwd).includes(ref)) return { error: 'server.cwd cannot name a secret' };
      if (!secrets.some((x) => x.name === ref)) return { error: `server uses {{secret:${ref}}}, which secrets does not declare` };
    }
  }
  for (const sec of secrets) {
    if (!carriers.some((v) => secretRefsIn(v).includes(sec.name))) return { error: `secret ${sec.name} is declared and ${server.url ? 'no header' : 'no argument or variable'} uses it` };
  }

  // How long one tool call of this server may take (see toolCallTimeoutMs in mcp.ts). Only a
  // server whose tools wait on long work (a render, a generation) needs more than the default.
  if (srv.toolTimeoutSeconds !== undefined) {
    const t = srv.toolTimeoutSeconds;
    if (!Number.isInteger(t) || t < MIN_TOOL_TIMEOUT_SECONDS || t > MAX_TOOL_TIMEOUT_SECONDS) return { error: 'server.toolTimeoutSeconds is not valid' };
    server.toolTimeoutSeconds = t;
  }

  const toolRisk: Record<string, McpToolClass> = {};
  if (p.toolRisk !== undefined) {
    if (!p.toolRisk || typeof p.toolRisk !== 'object' || Array.isArray(p.toolRisk)) return { error: 'toolRisk must be a map' };
    const entries = Object.entries(p.toolRisk);
    if (entries.length > MAX_PRESET_TOOLS) return { error: `toolRisk has more than ${MAX_PRESET_TOOLS} entries` };
    for (const [tool, cls] of entries) {
      if (!TOOL_RE.test(tool) || !isMcpToolClass(cls)) return { error: `toolRisk.${tool} is not valid` };
      toolRisk[tool] = cls;
    }
  }

  // The tools whose addresses a file may be sent to: each one classified here, and not as one
  // that brings in outside content.
  const uploadTools: string[] = [];
  if (p.uploadTools !== undefined) {
    if (!Array.isArray(p.uploadTools) || p.uploadTools.length > 20) return { error: 'uploadTools must be a short list of tool names' };
    for (const tool of p.uploadTools) {
      if (typeof tool !== 'string' || !TOOL_RE.test(tool) || uploadTools.includes(tool)) return { error: 'uploadTools has a name that is not valid' };
      if (!['acts', 'approve'].includes(toolRisk[tool])) return { error: `uploadTools.${tool} must be classified in toolRisk as acts or approve` };
      uploadTools.push(tool);
    }
  }
  const uploadHosts: string[] = [];
  if (p.uploadHosts !== undefined || uploadTools.length) {
    if (!Array.isArray(p.uploadHosts) || !p.uploadHosts.length || p.uploadHosts.length > 10) return { error: 'uploadHosts must list the hosts the upload addresses are on (with uploadTools)' };
    if (!uploadTools.length) return { error: 'uploadHosts needs uploadTools' };
    for (const host of p.uploadHosts) {
      if (!isUploadHost(host) || uploadHosts.includes(host)) return { error: 'uploadHosts takes a plain host name in lower case with the folder of the uploads (host/folder/), or host/ for a whole host that is the service\'s own' };
      uploadHosts.push(host);
    }
  }

  const req = p.requires && typeof p.requires === 'object' ? p.requires : {};
  const setup = (Array.isArray(req.setup) ? req.setup : []).slice(0, 6)
    .map((s: any) => ({ ...(str(s?.run, 200) ? { run: str(s.run, 200) } : {}), ...(str(s?.then, 400) ? { then: str(s.then, 400) } : {}) }))
    .filter((s: { run?: string; then?: string }) => s.run || s.then);

  const homepage = str(p.homepage, 200);
  return {
    preset: {
      name: p.name,
      title: p.title,
      description,
      version: p.version,
      author: str(p.author, 80),
      ...(homepage.startsWith('https://') ? { homepage } : {}),
      server,
      ...(secrets.length ? { secrets } : {}),
      requires: { launcher, notes: strList(req.notes, 6, 300), setup },
      toolRisk,
      ...(uploadTools.length ? { uploadTools, uploadHosts } : {}),
      // Always derived: the gate matches an agent's line against the server's name.
      toolsMd: normServer(p.title),
      tips: strList(p.tips, 6, 300),
    },
  };
}

/**
 * The arguments a server is started with, once its placeholders are filled in from its env:
 * `{{UNITY_PROJECT}}` becomes the value of UNITY_PROJECT. A placeholder whose variable is empty
 * (the user left it blank) drops its argument, and the flag before it when there is one, so
 * `--project-path {{UNITY_PROJECT}}` disappears whole and the server falls back to its own
 * default. An argument without placeholders is passed as it is.
 */
export function expandServerArgs(args: unknown, env: unknown): string[] {
  const vars = env && typeof env === 'object' && !Array.isArray(env) ? (env as Record<string, unknown>) : {};
  const list = Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : [];
  const out: string[] = [];
  for (const arg of list) {
    let blank = false;
    const value = arg.replace(PLACEHOLDER_RE, (_m, name: string) => {
      const v = vars[name];
      if (typeof v === 'string' && v.trim()) return v.trim();
      blank = true;
      return '';
    });
    if (blank && !value.trim()) {
      if (out.length && out[out.length - 1].startsWith('-')) out.pop();
      continue;
    }
    out.push(value);
  }
  return out;
}

/**
 * The folder a local server starts in, its placeholders filled in from the env (a ComfyUI
 * install, a project). Null when the entry names none or a placeholder is still blank: the
 * server then starts where HydraOps runs, as it always did.
 */
export function expandServerCwd(cwd: unknown, env: unknown): string | null {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  const vars = env && typeof env === 'object' && !Array.isArray(env) ? (env as Record<string, unknown>) : {};
  let blank = false;
  const value = cwd.replace(PLACEHOLDER_RE, (_m, name: string) => {
    const v = vars[name];
    if (typeof v === 'string' && v.trim()) return v.trim();
    blank = true;
    return '';
  }).trim();
  return blank || !value ? null : value;
}

/** What identifies an installed entry as "untouched since it was installed" (env and the switch are the user's). */
export function presetEntryHash(entry: any): string {
  const risk = entry?.toolRisk && typeof entry.toolRisk === 'object' ? entry.toolRisk : {};
  const sorted = Object.keys(risk).sort().map((k) => [k, risk[k]]);
  // The working folder joins the hash only when there is one, so entries installed before it existed keep their hash.
  // The headers join it the same way: an entry without them keeps the hash it had.
  const headers = entry?.headers && typeof entry.headers === 'object' && Object.keys(entry.headers).length ? [Object.keys(entry.headers).sort().map((k) => [k, entry.headers[k]])] : [];
  // And so does the sign-in: an entry without one keeps the hash it had.
  const signIn = entry?.auth === 'oauth' ? [['auth', 'oauth', typeof entry.scope === 'string' ? entry.scope : '']] : [];
  // And the tools a file may be sent through: an entry without them keeps the hash it had.
  const uploads = (Array.isArray(entry?.uploadTools) && entry.uploadTools.length) || (Array.isArray(entry?.uploadHosts) && entry.uploadHosts.length)
    ? [['uploadTools', [...(entry.uploadTools ?? [])].map(String).sort(), [...(Array.isArray(entry.uploadHosts) ? entry.uploadHosts : [])].map(String).sort()]] : [];
  // And the rule of the project's folder: an entry without one keeps the hash it had.
  const rule = projectFolderOf(entry);
  const follows = rule ? [['projectFolder', rule.env, rule.marker]] : [];
  return createHash('sha256').update(JSON.stringify([entry?.command ?? null, entry?.args ?? null, entry?.url ?? null, sorted, ...(entry?.cwd ? [entry.cwd] : []), ...headers, ...signIn, ...uploads, ...follows])).digest('hex');
}

/**
 * The MCP config entry a preset installs. Updating keeps what is the user's in the entry
 * it replaces: the on/off switch and the values of the environment variables the preset
 * still defines (a port, a host).
 */
export function presetServerEntry(preset: ConnectionPreset, previous?: any): Record<string, unknown> {
  const env: Record<string, string> = { ...(preset.server.env ?? {}) };
  const prevEnv = previous?.env && typeof previous.env === 'object' ? previous.env : {};
  for (const k of Object.keys(env)) if (typeof prevEnv[k] === 'string' && prevEnv[k]) env[k] = prevEnv[k];
  const entry: Record<string, unknown> = {
    ...(preset.server.command ? { command: preset.server.command, args: [...(preset.server.args ?? [])], ...(preset.server.cwd ? { cwd: preset.server.cwd } : {}) } : { url: preset.server.url }),
    // The headers carry the names of the keys, never the keys: those are saved in the key store.
    ...(preset.server.headers ? { headers: { ...preset.server.headers } } : {}),
    ...(preset.server.auth ? { auth: preset.server.auth, ...(preset.server.scope ? { scope: preset.server.scope } : {}) } : {}),
    ...(preset.secrets?.length ? { secrets: Object.fromEntries(preset.secrets.map(({ name, ...rest }) => [name, rest])) } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    switch: previous?.switch === 'off' ? 'off' : 'on',
    toolRisk: { ...preset.toolRisk },
    ...(preset.uploadTools?.length && preset.uploadHosts?.length ? { uploadTools: [...preset.uploadTools], uploadHosts: [...preset.uploadHosts] } : {}),
    ...(preset.server.toolTimeoutSeconds ? { toolTimeoutSeconds: preset.server.toolTimeoutSeconds } : {}),
    ...(preset.server.projectFolder ? { projectFolder: { ...preset.server.projectFolder } } : {}),
  };
  const marker: PresetMarker = { name: preset.name, version: preset.version, hash: presetEntryHash(entry) };
  return { ...entry, preset: marker };
}

/** The marker of an installed entry, or null for a server the user configured by hand. */
export function presetMarkerOf(entry: any): PresetMarker | null {
  const m = entry?.preset;
  return m && isValidPresetName(m.name) && typeof m.version === 'string' && typeof m.hash === 'string' ? { name: m.name, version: m.version, hash: m.hash } : null;
}

/** True when a catalog entry's command, arguments or classification were edited after installing. */
export function isPresetEntryModified(entry: any): boolean {
  const m = presetMarkerOf(entry);
  return !!m && m.hash !== presetEntryHash(entry);
}

/**
 * True when an installed entry, at the preset's own version and not edited by the user, is
 * not the entry that preset installs now: an app that did not know one of the preset's fields
 * wrote it, and left the field out. Installing again writes it whole, and keeps what is the
 * user's (see presetServerEntry).
 */
export function isPresetEntryOutOfDate(preset: ConnectionPreset, entry: any): boolean {
  const m = presetMarkerOf(entry);
  if (!m || m.name !== preset.name || m.version !== preset.version || isPresetEntryModified(entry)) return false;
  return presetMarkerOf(presetServerEntry(preset, entry))!.hash !== m.hash;
}

/** How the server is started, for the preview ("uvx mcp-for-blender==2.1.3"). */
export function presetCommandLine(preset: ConnectionPreset): string {
  return preset.server.command ? [preset.server.command, ...(preset.server.args ?? [])].join(' ') : String(preset.server.url ?? '');
}

/** How to get a launcher that is missing. */
export function launcherInstallHint(launcher: PresetLauncher, platform: string = process.platform): { command?: string; url: string } | null {
  if (launcher === 'uvx') {
    return {
      command: platform === 'win32' ? 'winget install astral-sh.uv' : platform === 'darwin' ? 'brew install uv' : 'curl -LsSf https://astral.sh/uv/install.sh | sh',
      url: 'https://docs.astral.sh/uv/getting-started/installation/',
    };
  }
  if (launcher === 'npx') return { ...(platform === 'win32' ? { command: 'winget install OpenJS.NodeJS.LTS' } : platform === 'darwin' ? { command: 'brew install node' } : {}), url: 'https://nodejs.org/' };
  if (launcher === 'docker') return { url: 'https://docs.docker.com/get-started/get-docker/' };
  if (launcher === 'unity') {
    // Unity Hub installs the CLI too; these are the stand-alone installs Unity documents.
    return { command: platform === 'win32' ? 'winget install Unity.CLI' : 'brew install --cask unity-cli', url: 'https://docs.unity.com/en-us/unity-cli/use-unity-cli' };
  }
  return null;
}
