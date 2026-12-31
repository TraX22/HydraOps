import { z } from "zod";
import { keepToolImage, toolImageMarker } from './tool-images.js';
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { HydraTool } from "./types.js";
import { classifyMcpTool } from "./provenance.js";
import { isUploadHost } from './connection-links.js';
import { redactSecrets } from "./guard.js";
import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { MIN_TOOL_TIMEOUT_SECONDS, MAX_TOOL_TIMEOUT_SECONDS, expandServerArgs, expandServerCwd } from "./presets.js";
import { LOCAL_SECRETS_ROUTE, PROXY_TOKEN_FILE, PROXY_TOKEN_HEADER, fillLocalSecrets, insecureSecretUrl, isSecretLocal, isSecretRemote, keyStoreDir, proxiedConnection } from "@hydraops/config";

// --- Server state types ---
export type McpServerState = 'connecting' | 'connected' | 'failed' | 'timeout' | 'disconnected';

/** One tool of a connection, as a worker reports it. */
export interface ReportedMcpTool {
  name: string;
  description?: string;
  /** Its entry lets a file be sent to an address this tool returns: it brings connection_file. */
  upload?: true;
}
const REPORTED_TOOLS_MAX = 300;
const REPORTED_DESCRIPTION_MAX = 160;

export interface McpServerStatus {
  name: string;
  state: McpServerState;
  toolCount: number;
  /** Tools nobody classified (no toolRisk entry, known server or annotation): they ask for approval. */
  unclassified?: number;
  /** A connected server's tools, by the name an agent calls them: what the interface lists as granted (the server never talks to a connection itself). */
  tools?: ReportedMcpTool[];
  error?: string;
  connectedAt?: string;
  transport: 'stdio' | 'sse' | 'http' | 'unknown';
}

// --- Improved JSON Schema → Zod conversion ---
export function jsonSchemaToZod(jsonSchema: any): z.ZodType<any> {
  if (!jsonSchema || typeof jsonSchema !== 'object') return z.string();

  // Handle root-level non-object schemas
  if (jsonSchema.type && jsonSchema.type !== 'object' && !jsonSchema.properties) {
    return convertType(jsonSchema, []);
  }

  if (!jsonSchema.properties && jsonSchema.type !== 'object') return z.string();

  const properties = jsonSchema.properties || {};
  const required = jsonSchema.required || [];
  const shape: Record<string, z.ZodType<any>> = {};

  for (const [key, val] of Object.entries<any>(properties)) {
    shape[key] = convertType(val, required, key);
  }
  return z.object(shape);
}

/**
 * A parameter that may also be null is written `type: ["null", "boolean"]`, or as an `anyOf` /
 * `oneOf` of its type and null. Null only says "may be left out", which every optional
 * parameter already is: the parameter is the other type. Read as text instead, a true/false
 * or a number went to the server in quotes and was refused there.
 */
function withoutNull(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if (Array.isArray(val.type)) {
    const real = val.type.filter((t: unknown) => t !== 'null');
    if (real.length === 1) return { ...val, type: real[0] };
    // integer and number together are a number; anything wider stays text, as before.
    if (real.length && real.every((t: unknown) => t === 'integer' || t === 'number')) return { ...val, type: 'number' };
    const { type: _wide, ...rest } = val;
    return rest;
  }
  const branches = val.anyOf ?? val.oneOf;
  if (Array.isArray(branches)) {
    const real = branches.filter((b: any) => b && typeof b === 'object' && b.type !== 'null');
    if (real.length === 1 && real.length < branches.length) {
      const { anyOf: _a, oneOf: _o, ...rest } = val;
      return withoutNull({ ...real[0], ...rest });
    }
  }
  return val;
}

function convertType(raw: any, required: string[], key?: string): z.ZodType<any> {
  let zType: any = z.string();
  const val = withoutNull(raw) ?? {};
  // The values left once null is taken out of an enum that allowed it.
  const options: unknown[] | null = Array.isArray(val.enum) ? val.enum.filter((v: unknown) => v !== null) : null;

  if (options && options.length && options.every((v) => typeof v === 'string')) {
    // Enum support
    if (options.length === 1) {
      zType = z.literal(options[0] as string);
    } else {
      zType = z.enum(options as [string, ...string[]]);
    }
  } else if (options && options.length && options.every((v) => typeof v === 'number')) {
    // A choice among numbers stays a number (the description names the choices): written as a
    // union it becomes an anyOf, which some local parsers cannot read.
    zType = z.number();
  } else if (options && options.length && options.every((v) => typeof v === 'boolean')) {
    zType = z.boolean();
  } else if (val.type === 'string') {
    zType = z.string();
  } else if (val.type === 'number' || val.type === 'integer') {
    zType = z.number();
  } else if (val.type === 'boolean') {
    zType = z.boolean();
  } else if (val.type === 'array') {
    if (val.items) {
      zType = z.array(convertType(val.items, []));
    } else {
      zType = z.array(z.string());
    }
  } else if (val.type === 'object') {
    // Nested object support
    if (val.properties) {
      zType = jsonSchemaToZod(val);
    } else {
      zType = z.record(z.string(), z.string());
    }
  } else if (val.oneOf || val.anyOf) {
    // Local LLMs parser (llama.cpp) crashes with "Cannot determine type of item" on anyOf schemas.
    // We fall back to string as the safest universal primitive.
    zType = z.string();
  }

  // Nullable support: LLMs (like Mistral API) reject 'anyOf' which is generated by .nullable().
  // Using .optional() instead is a safer pattern for function calling.
  if (val.nullable === true) {
    zType = zType.optional();
  }

  const numbers = options && options.length > 1 && options.every((v) => typeof v === 'number') ? `One of: ${options.join(', ')}.` : '';
  const description = [typeof val.description === 'string' ? val.description : '', numbers].filter(Boolean).join(' ');
  if (description) {
    zType = zType.describe(description);
  }

  if (key && !required.includes(key)) {
    zType = zType.optional();
  }

  return zType;
}

// --- Timeout utility ---
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/**
 * How long one tool call of a server may take: 30 seconds unless its entry in the MCP config
 * sets `toolTimeoutSeconds` (30 to 3600). A server whose tools wait on long work, such as a
 * generation that takes minutes, would otherwise have every such call cut short.
 */
export function toolCallTimeoutMs(config: any): number {
  const s = Number(config?.toolTimeoutSeconds);
  if (!Number.isFinite(s)) return MIN_TOOL_TIMEOUT_SECONDS * 1000;
  return Math.min(MAX_TOOL_TIMEOUT_SECONDS, Math.max(MIN_TOOL_TIMEOUT_SECONDS, Math.floor(s))) * 1000;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, name: string): Promise<T> {
  let timeoutHandle: any;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error(`Timeout de ${timeoutMs}ms agotado para ${name}`)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutHandle));
}

// --- Kill transport helper ---
function killTransport(transport: any): void {
  if (!transport) return;
  try { transport.close?.(); } catch (_) {}
  try { transport.kill?.(); } catch (_) {}
  try { transport._process?.kill?.(); } catch (_) {}
  try { transport.process?.kill?.(); } catch (_) {}
}

// --- Tool-result sanitisation ---
// Overall cap on the text an MCP result can produce. A Playwright screenshot (an
// `image` part with base64) or a full DOM snapshot used to be dumped raw (100k+
// tokens) and overflow the context window of local models; images are replaced by
// markers below, and the text goes whole to the task vault, which hands the model a
// digest (see vault.ts). This only stops a runaway result.
const MAX_MCP_OUTPUT = 200_000;

// Estimates the size (KB) of a non-text part's original payload for the marker,
// without dumping its content. Base64 ≈ 3/4 of the real bytes.
function partSizeKB(part: any): number {
  const raw = part?.data ?? part?.blob ?? "";
  const len = typeof raw === "string" ? raw.length : 0;
  return Math.max(1, Math.round((len * 0.75) / 1024));
}

// Turns an MCP result's `content` array into text that is safe for the context:
// text is kept; images/audio/blobs are replaced by a marker with their size
// (never their base64); resources and the rest are serialised and truncated.
// The total is capped to MAX_MCP_OUTPUT.
function sanitizeMcpContent(content: any[], toolName: string): string {
  const parts: string[] = (Array.isArray(content) ? content : []).map((c: any) => {
    if (c && typeof c.text === "string") return c.text;
    const type = c?.type;
    if (type === "image" || type === "audio") {
      const mime = c?.mimeType || type;
      // A picture is kept aside and handed to a model that can see it (see tool-images.ts).
      const id = type === 'image' ? keepToolImage(mime, c?.data) : null;
      if (id) return toolImageMarker(id, String(mime).toLowerCase().split(';')[0].trim(), partSizeKB(c));
      return `[${type} ${mime} omitted: ~${partSizeKB(c)} KB — not embeddable in text context]`;
    }
    if (type === "resource" && c?.resource) {
      const r = c.resource;
      if (typeof r.text === "string") return r.text;
      return `[resource ${r.mimeType || ""} ${r.uri || ""} omitted: ~${partSizeKB(r)} KB]`;
    }
    // Unknown part: serialise but bounded, so we don't dump huge blobs.
    const s = JSON.stringify(c);
    return s.length > 1_000 ? s.slice(0, 1_000) + `…[${type || "?"} part truncated]` : s;
  });

  let out = parts.join("\n");
  if (out.length > MAX_MCP_OUTPUT) {
    const omitted = out.length - MAX_MCP_OUTPUT;
    console.warn(`[MCP Tool Exec] ${toolName} result truncated: ${omitted} chars omitted (cap ${MAX_MCP_OUTPUT}).`);
    out = out.slice(0, MAX_MCP_OUTPUT) + `\n…[result truncated, ${omitted} chars omitted]`;
  }
  return out;
}

/**
 * The keys a program is started with, asked of the key-proxy for this one start. The token it
 * asks for is in a file next to the key store that only the user can read. What comes back is
 * put in the program's arguments or environment by the caller and kept nowhere else.
 */
async function localSecretsFor(serverName: string): Promise<Record<string, string>> {
  const base = (process.env.KEY_PROXY_URL || "").trim().replace(/\/$/, "");
  if (!base) throw new Error("this connection has a key, and the key-proxy that holds it is not running");
  let token = "";
  try { token = (await readFile(path.join(keyStoreDir, PROXY_TOKEN_FILE), "utf-8")).trim(); } catch { /* answered below */ }
  if (!token) throw new Error("this connection has a key, and the key-proxy's token could not be read (is the key-proxy running?)");
  let res: Response;
  try {
    res = await fetch(`${base}${LOCAL_SECRETS_ROUTE}${encodeURIComponent(serverName)}`, { method: "POST", headers: { [PROXY_TOKEN_HEADER]: token } });
  } catch {
    throw new Error("this connection has a key, and the key-proxy that holds it did not answer");
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === "string" && body.error ? body.error : `the key-proxy answered ${res.status} when asked for this connection's key`);
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(body?.secrets ?? {})) if (typeof v === "string") secrets[k] = v;
  return secrets;
}

/**
 * Takes a program's output as it arrives, in pieces cut anywhere (in the middle of a line, of
 * a key, of a character), and gives it back in whole lines, each gone through by `scrub`
 * before it is given to `emit`. Looking for a key piece by piece would miss one that came in
 * two halves. A line that never ends is not held for ever: past `maxCarry` characters it is
 * scrubbed and given back, except its last `keep` characters, which wait for the rest (so a
 * key cut there is still found whole). `end` gives back what is left.
 */
export function lineScrubber(scrub: (line: string) => string, emit: (text: string) => void, maxCarry = 16384, keep = 4096) {
  const decoder = new StringDecoder("utf8");
  let carry = "";
  const drain = () => {
    let at: number;
    while ((at = carry.indexOf("\n")) >= 0) {
      emit(scrub(carry.slice(0, at + 1)));
      carry = carry.slice(at + 1);
    }
    if (carry.length > maxCarry) {
      const clean = scrub(carry);
      emit(clean.slice(0, Math.max(0, clean.length - keep)));
      carry = clean.slice(Math.max(0, clean.length - keep));
    }
  };
  return {
    write(chunk: unknown): void {
      carry += typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk ?? "");
      drain();
    },
    end(): void {
      carry += decoder.end();
      drain();
      if (carry) { emit(scrub(carry)); carry = ""; }
    },
  };
}

/**
 * The values to take out of a program's output, longest first, each with its own lines when it
 * has several (a certificate, a private key): the output is gone through line by line, and a
 * value of several lines would otherwise never be found in any one of them.
 */
export function withTheirLines(values: string[]): string[] {
  const out: string[] = [];
  const add = (v: string) => { const t = v.trim(); if (t.length >= 6 && !out.includes(t)) out.push(t); };
  for (const value of values) {
    if (typeof value !== "string") continue;
    add(value);
    // (`add` keeps the same minimum for a line as for a whole value.)
    if (/[\r\n]/.test(value)) for (const line of value.split(/\r?\n/)) add(line);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** A variable or an option whose name says its value is a secret. */
const SECRET_NAME = /(key|token|secret|passw|pwd|auth|credential|bearer)/i;

/**
 * The values an entry holds, written by hand, under a name that says they are secret: the
 * value of a variable called API_KEY or GITHUB_TOKEN, the argument after `--api-key` or
 * `--token`, the value in `--password=…`. A program that prints one of them when it fails
 * must not get it onto its card or into a log. A value that only names a key
 * (`{{secret:NAME}}`) or is too short to be one is left out.
 */
export function sensitiveLiteralsOf(entry: unknown): string[] {
  const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const out: string[] = [];
  const take = (v: unknown) => { if (typeof v === "string" && v.trim().length >= 8 && !v.includes("{{") && !out.includes(v.trim())) out.push(v.trim()); };
  const env = e.env && typeof e.env === "object" && !Array.isArray(e.env) ? (e.env as Record<string, unknown>) : {};
  for (const [name, value] of Object.entries(env)) if (SECRET_NAME.test(name)) take(value);
  const args = Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === "string") : [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("-") || !SECRET_NAME.test(args[i])) continue;
    const eq = args[i].indexOf("=");
    if (eq > 0) take(args[i].slice(eq + 1));
    else if (i + 1 < args.length && !args[i + 1].startsWith("-")) take(args[i + 1]);
  }
  return out;
}

/**
 * The same for a remote connection: the values its entry sends in headers, written by hand
 * (`Authorization: Bearer …`, `X-Api-Key: …`), whole and without the scheme word in front. A
 * header that only names a key (`{{secret:NAME}}`) is filled by the key-proxy and never
 * reaches this process, so there is nothing of it to take out here.
 */
export function headerLiteralsOf(entry: unknown): string[] {
  const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const headers = e.headers && typeof e.headers === "object" && !Array.isArray(e.headers) ? (e.headers as Record<string, unknown>) : {};
  const out: string[] = [];
  const take = (v: string) => { const t = v.trim(); if (t.length >= 8 && !t.includes("{{") && !out.includes(t)) out.push(t); };
  for (const value of Object.values(headers)) {
    if (typeof value !== "string") continue;
    take(value);
    const bare = /^\s*[A-Za-z][\w-]*\s+(\S.*)$/.exec(value)?.[1];
    if (bare) take(bare);
  }
  return out;
}

/** How much of what a program wrote to its error output is kept, to say why it did not start. */
const STDERR_TAIL_CHARS = 4000;
const NOISE_HAS_WORD = /[A-Za-z0-9]{2}/;
const NOISE_RUNTIME = /^(Node\.js v\d|node:internal\/|Traceback \(most recent call last\))/;
// "Error: …", "ModuleNotFoundError: …", "error: …", "fatal: …", "panic: …"
const ERROR_LINE = /^([A-Za-z_.]{0,60}(Error|Exception)|error|fatal|panic)\b[:\s]/;

/**
 * The last words of a program that did not start, short enough for its card: its last few
 * lines of error output, without colour codes, with anything that looks like a key taken
 * out. Empty when it wrote nothing.
 */
export function programLastWords(stderr: string, maxLines = 4, maxChars = 500): string {
  const plain = String(stderr ?? "")
    // Colour and cursor codes of a terminal.
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/\r/g, "");
  // Without what says nothing by itself: the frames of a stack, a lone bracket, the caret
  // under a line of code, the runtime's signature.
  const noise = (l: string) => l.startsWith("at ") || !NOISE_HAS_WORD.test(l) || l === "throw err;" || NOISE_RUNTIME.test(l) || l.startsWith('File "');
  const lines = plain.split("\n").map((l) => l.trim()).filter((l) => l && !noise(l));
  if (!lines.length) return "";
  // The line that names the error leads, with what follows it; a program that names none
  // gives its last lines.
  let from = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (ERROR_LINE.test(lines[i])) { from = i; break; }
  const picked = from >= 0 ? lines.slice(from, from + maxLines) : lines.slice(-maxLines);
  let text = redactSecrets(picked.join(" · "));
  if (text.length > maxChars) text = from >= 0 ? text.slice(0, maxChars - 1) + "…" : "…" + text.slice(-(maxChars - 1));
  return text;
}

/**
 * What a connection's card says when its program could not be started: the error, and what
 * the program itself said before it went. "Connection closed" alone tells the user nothing:
 * the reason (a missing package, a wrong argument, an address in use) is in its last lines.
 */
export function startFailureMessage(error: string, stderr: string): string {
  const said = programLastWords(stderr);
  const base = /Connection closed/i.test(error) ? "The program ended before it answered" : error;
  if (!said) return /Connection closed/i.test(error) ? `${base}, without saying why.` : base;
  return `${base}. It said: ${said}`;
}

// A server that did not connect, or connected with nothing to offer, is retried by the next
// task or heartbeat, not more often than this.
const RETRY_COOLDOWN_MS = 60_000;
// Left alone (nobody asking for it), a server that keeps ending the same way is tried less
// and less often, up to this long between tries. A server whose program is simply not open
// (Unity's editor closed) used to be started again every minute for as long as the app ran.
const RETRY_BACKOFF_MAX_MS = 10 * 60_000;
// A server that reports a lost connection is restarted, not more often than this.
const RESTART_COOLDOWN_MS = 30_000;
// What a server says when the thing it drives is gone (checked on the start of a result).
const DOWNSTREAM_LOST = /\bnot connected\b|connection (?:refused|lost|closed|reset)|ECONNREFUSED|ECONNRESET/i;

/**
 * The part of an MCP config a set of agents can actually use: the servers their tools.md
 * lines name (the server itself, or one of its tools). A worker connects only these, so
 * a server no agent of its kind was given is not started there at all.
 */
/** One server's entry of the stored MCP config, by name (case and spaces do not matter); null when there is none. */
function mcpServerEntry(configStr: string, serverName: string): any | null {
  const norm = (v: string) => v.replace(/\s+/g, '_').toLowerCase();
  try {
    const servers = JSON.parse(configStr || '{}')?.mcpServers;
    if (!servers || typeof servers !== 'object') return null;
    const key = Object.keys(servers).find((k) => norm(k) === norm(serverName));
    return key ? servers[key] ?? null : null;
  } catch {
    return null;
  }
}

/** The `env` of one server of the stored MCP config, by name; empty when there is none. */
export function mcpServerEnv(configStr: string, serverName: string): Record<string, string> {
  const env = mcpServerEntry(configStr, serverName)?.env;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return {};
  return Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
}

/**
 * The folders one server's entry points at: every argument (placeholders filled in) and env
 * value that is an absolute path. They are where that connection's tools leave their output
 * (a Unity project's captures), so the harvester may bring media from there into the task
 * (see harvest-files.ts, which also checks that each one exists).
 */
export function mcpServerDirs(configStr: string, serverName: string): string[] {
  const entry = mcpServerEntry(configStr, serverName);
  if (!entry) return [];
  const env = mcpServerEnv(configStr, serverName);
  const cwd = expandServerCwd(entry.cwd, env);
  const values = [...expandServerArgs(entry.args, env), ...Object.values(env), ...(cwd ? [cwd] : [])].map((v) => v.trim());
  return [...new Set(values.filter((v) => v && path.isAbsolute(v)))];
}

/**
 * Where a task's tools find files and connections: the task's own folder, the user's
 * attachments, and each connection's configured address and folders. The live task and a
 * call the user approved later both build their context from here, so an approved call
 * (a model download, an upload) works on the same task folder and the same ComfyUI.
 */
/**
 * The hosts a file may be uploaded to through this tool, or null: the tool is named in the
 * entry's `uploadTools` and the entry names hosts in `uploadHosts`. The only way an address
 * becomes one a file may be sent to. The entry is written by the user or by a preset they
 * installed; a server nobody reviewed never gets it, nor a tool that brings in outside
 * content or that nobody classified, whatever the entry says.
 */
export function uploadHostsOf(config: unknown, toolName: string, classified: { readsExternal?: boolean; basis?: string }, unreviewed: boolean): string[] | null {
  const tools = (config as any)?.uploadTools; const hosts = (config as any)?.uploadHosts;
  if (unreviewed || !Array.isArray(tools) || !tools.includes(toolName) || !Array.isArray(hosts)) return null;
  if (classified.readsExternal === true || classified.basis !== 'configured') return null;
  const plain = hosts.filter(isUploadHost).slice(0, 20);
  return plain.length ? plain : null;
}

export function taskFilesContext(storageDir: string, taskId: string, mcpServersConfigStr: string) {
  return {
    filesDir: path.join(storageDir, "results", taskId),
    uploadsDir: path.join(storageDir, "uploads"),
    connectionEnv: (server: string) => mcpServerEnv(mcpServersConfigStr, server),
    connectionDirs: (server: string) => mcpServerDirs(mcpServersConfigStr, server),
  };
}

export function filterMcpConfigForTools(configStr: string, toolLines: string[]): string {
  let parsed: any;
  try { parsed = JSON.parse(configStr); } catch { return '{"mcpServers":{}}'; }
  const norm = (v: string) => v.replace(/\s+/g, '_').toLowerCase();
  const lines = toolLines.map(norm).filter(Boolean);
  const kept: Record<string, unknown> = {};
  for (const [name, cfg] of Object.entries<any>(parsed?.mcpServers ?? {})) {
    const server = norm(name);
    if (lines.some((l) => l === server || l.startsWith(server + '_'))) kept[name] = cfg;
  }
  return JSON.stringify({ mcpServers: kept });
}

// --- Main MCP Client Manager ---
export class McpClientManager {
  // Cooldowns are parameters so the tests need not wait a minute.
  constructor(private readonly opts: { retryCooldownMs?: number; restartCooldownMs?: number; retryBackoffMaxMs?: number } = {}) {}

  private clients = new Map<string, Client>();
  private transports = new Map<string, any>();
  public mcpTools = new Map<string, HydraTool>();

  // Per-server state tracking
  private serverStatuses = new Map<string, McpServerStatus>();

  // Store original config per server for reconnection
  private serverConfigs = new Map<string, any>();
  // The keys each started program was given, kept only to take them out of what that program
  // says back (a tool's result, an error): a server that repeats its own key does not get it
  // to the model, the task's record or a log.
  private handedSecrets = new Map<string, string[]>();

  // The end of what each started program wrote to its error output, to say why it did not start.
  private lastStderr = new Map<string, string>();
  // What flushes the rest of a program's error output (a last line without its line break).
  private stderrFlush = new Map<string, () => void>();

  /** `text` without the keys the server's program was started with. */
  private withoutSecrets(serverName: string, text: string): string {
    let out = text;
    for (const secret of this.handedSecrets.get(serverName) ?? []) if (secret.length >= 6) out = out.split(secret).join("[key removed]");
    return out;
  }

  /** Forgets what a server's program wrote and was given: called when it is stopped or started again. */
  private forgetProgramOutput(serverName: string): void {
    this.lastStderr.delete(serverName);
    this.stderrFlush.delete(serverName);
    this.handedSecrets.delete(serverName);
  }

  // The config the servers were last (re)connected from, and the connection round in
  // flight, so that a worker's start-up warm-up and its first task share one round.
  private currentConfigStr: string | null = null;
  private round: Promise<void> | null = null;
  // Each server's config as applied (JSON), to reconnect only what changed.
  private appliedConfigs = new Map<string, string>();
  // The tools each server registered, to remove exactly those when it goes away.
  private serverTools = new Map<string, Set<string>>();

  /** The server a registered tool came from (its display name), for the tool index. */
  serverOfTool(toolName: string): string | undefined {
    for (const [server, names] of this.serverTools) if (names.has(toolName)) return server;
    return undefined;
  }
  /** Whether a server is a program started on this computer (a command), as opposed to an address. */
  isLocalServer(serverName: string): boolean {
    const cfg = this.serverConfigs.get(serverName);
    return !!cfg && typeof cfg.command === 'string' && cfg.command.trim() !== '';
  }
  // When each server was last retried / restarted, to keep a broken one from costing
  // every task a connection timeout.
  private lastRetryAt = new Map<string, number>();
  // How many tries in a row left a server as it was (not connected, or with no tools). It
  // stretches the wait between background tries, and is forgotten the moment the server
  // offers tools, its entry changes or the user asks for it.
  private retryStreak = new Map<string, number>();
  // The newest reconnect request (Tools → Connections → Reconnect) this manager has acted
  // on. Starts at "now": a request stored before this worker started is not for it.
  private reconnectRequestAt = Date.now();

  /**
   * Brings the MCP servers in line with `configStr` and returns once they are usable or
   * `waitMs` has passed (the round goes on in the background). A different config
   * touches only the servers that were added, removed or changed — the rest keep their
   * connection; the same config retries the servers that failed, timed out or connected
   * with no tools. Called at worker start and on its heartbeat (waitMs 0) and before every
   * task. A task is someone who wants the server now: it retries after a minute at most. The
   * heartbeat is nobody in particular: it retries less and less often (see retryFailed).
   */
  async ensure(configStr: string, waitMs = 15_000): Promise<void> {
    const settle = (ms: number) => (this.round && ms > 0 ? Promise.race([this.round, new Promise<void>((r) => setTimeout(r, ms))]) : Promise.resolve());
    // The servers that said their tools changed are connected again, to register what they have now.
    if (this.staleTools.size && !this.round && configStr === this.currentConfigStr) {
      const again: Record<string, any> = {};
      for (const name of [...this.staleTools]) {
        const json = this.appliedConfigs.get(name);
        await this.disconnectServer(name);
        if (json) again[name] = JSON.parse(json);
      }
      const names = Object.keys(again);
      if (names.length) {
        console.log(`[MCP] Connecting again, their tools changed: ${names.join(', ')}`);
        this.startRound(this.connectServers({ mcpServers: again }));
      }
    }
    if (configStr !== this.currentConfigStr) {
      // Let a round that is still connecting finish first: closing under it leaves child processes behind.
      await settle(Math.max(waitMs, 15_000));
      let parsed: any;
      try { parsed = JSON.parse(configStr); } catch { parsed = { mcpServers: {} }; }
      const next = new Map<string, string>();
      for (const [name, cfg] of Object.entries<any>(parsed?.mcpServers ?? {})) next.set(name, JSON.stringify(cfg ?? {}));
      for (const name of [...this.appliedConfigs.keys()]) {
        if (next.get(name) !== this.appliedConfigs.get(name)) await this.disconnectServer(name);
      }
      const changed: Record<string, any> = {};
      for (const [name, json] of next) if (this.appliedConfigs.get(name) !== json) changed[name] = JSON.parse(json);
      this.appliedConfigs = next;
      this.currentConfigStr = configStr;
      const names = Object.keys(changed);
      if (names.length) {
        console.log(`[MCP] Connecting ${names.length} server(s): ${names.join(', ')}`);
        this.startRound(this.connectServers({ mcpServers: changed }));
      }
    } else if (!this.round) {
      this.startRound(this.retryFailed(waitMs > 0));
    }
    await settle(waitMs);
  }

  /** Closes one server and forgets its tools and status. */
  private async disconnectServer(serverName: string): Promise<void> {
    killTransport(this.transports.get(serverName));
    try { await this.clients.get(serverName)?.close(); } catch (_) {}
    this.clients.delete(serverName);
    this.transports.delete(serverName);
    this.forgetProgramOutput(serverName);
    for (const toolName of this.serverTools.get(serverName) ?? []) this.mcpTools.delete(toolName);
    this.serverTools.delete(serverName);
    this.serverStatuses.delete(serverName);
    this.serverConfigs.delete(serverName);
    this.lastRetryAt.delete(serverName);
    this.retryStreak.delete(serverName);
    this.staleTools.delete(serverName);
  }

  /** The connected servers that said their tools changed, and now list other tools than the ones registered. */
  private staleTools = new Set<string>();

  private startRound(work: Promise<unknown>): void {
    const p: Promise<void> = work.then(() => undefined, (e: any) => { console.error(`[MCP] connection round failed: ${e?.message ?? e}`); })
      .finally(() => { if (this.round === p) this.round = null; });
    this.round = p;
  }

  /**
   * Reconnects the servers left in `failed` / `timeout`, and the ones that connected but
   * registered no tool (a server that talks to a program which was not open: Unity's CLI
   * answers without tools until the editor is).
   *
   * `wanted`: a task is about to run and may need them. Each is then tried if a minute
   * (RETRY_COOLDOWN_MS) has passed since its last try or its connection. Without it (the
   * heartbeat), the wait doubles with every try that leaves the server as it was: a minute,
   * two, four, eight, then every RETRY_BACKOFF_MAX_MS. So the program a user opens later is
   * found by their next task at once, and one that is never opened is not started over and
   * over for nothing.
   */
  async retryFailed(wanted = false): Promise<number> {
    const now = Date.now();
    const cooldown = this.opts.retryCooldownMs ?? RETRY_COOLDOWN_MS;
    const longest = Math.max(cooldown, this.opts.retryBackoffMaxMs ?? RETRY_BACKOFF_MAX_MS);
    const waitFor = (name: string) => (wanted ? cooldown : Math.min(cooldown * 2 ** Math.min(this.retryStreak.get(name) ?? 0, 20), longest));
    const since = (st: McpServerStatus) => Math.max(this.lastRetryAt.get(st.name) ?? 0, st.connectedAt ? Date.parse(st.connectedAt) : 0);
    const due = [...this.serverStatuses.values()].filter((st) =>
      (st.state === 'failed' || st.state === 'timeout' || (st.state === 'connected' && st.toolCount === 0))
      && this.serverConfigs.has(st.name) && now - since(st) >= waitFor(st.name));
    if (!due.length) return 0;
    for (const st of due) this.lastRetryAt.set(st.name, now);
    const empty = due.filter((d) => d.state === 'connected').map((d) => d.name);
    const down = due.filter((d) => d.state !== 'connected').map((d) => d.name);
    if (down.length) console.log(`[MCP] Retrying ${down.length} server(s) that did not connect: ${down.join(', ')}`);
    if (empty.length) console.log(`[MCP] Retrying ${empty.length} server(s) that connected without tools: ${empty.join(', ')}`);
    await Promise.allSettled(due.map((st) => this.reconnectServer(st.name, this.serverConfigs.get(st.name))));
    for (const { name } of due) {
      const after = this.serverStatuses.get(name);
      // The wait counts from the end of the try: one that took minutes to time out is not due again the moment it ends.
      if (after?.state !== 'connected') this.lastRetryAt.set(name, Date.now());
      if (after?.state === 'connected' && after.toolCount > 0) this.retryStreak.delete(name);
      else this.retryStreak.set(name, (this.retryStreak.get(name) ?? 0) + 1);
    }
    return due.length;
  }

  /**
   * Restarts one server now, whatever its state and cooldown (the user asked for it).
   * False when this manager does not run that server: a worker only connects the servers
   * its agents use, so the one that does answers the request.
   */
  async reconnect(serverName: string): Promise<boolean> {
    const norm = (v: string) => v.replace(/\s+/g, '_').toLowerCase();
    const name = [...this.serverConfigs.keys()].find((k) => norm(k) === norm(serverName));
    if (!name) return false;
    this.lastRetryAt.set(name, Date.now());
    // The user is looking at it: whatever happens, the background tries start over from a minute.
    this.retryStreak.delete(name);
    console.log(`[MCP] Reconnecting ${name} (asked by the user)...`);
    await this.reconnectServer(name, this.serverConfigs.get(name));
    return true;
  }

  /**
   * Acts on the stored reconnect request (`{ server, at }`, written by the API when the
   * user presses Reconnect) if it is newer than the last one acted on. Called on the
   * worker's heartbeat with the raw stored value, or nothing.
   */
  async applyReconnectRequest(raw: string | null | undefined): Promise<boolean> {
    if (!raw) return false;
    let req: any;
    try { req = JSON.parse(raw); } catch { return false; }
    const at = Number(req?.at);
    if (!Number.isFinite(at) || at <= this.reconnectRequestAt || typeof req?.server !== 'string') return false;
    this.reconnectRequestAt = at;
    return this.reconnect(req.server);
  }

  async connectServers(mcpConfig: any) {
    if (!mcpConfig || !mcpConfig.mcpServers) return;
    // A remote server answers at once or not at all. A local one started through uvx, npx
    // or docker may have to download itself the first time (a minute is common), and
    // cutting that short kills the download, so it would never get to start: it gets
    // longer. Tasks do not wait for this (see ensure): they go on without the server.
    const REMOTE_TIMEOUT_MS = 10_000;
    const LOCAL_TIMEOUT_MS = 180_000;

    const connectionPromises = Object.entries<any>(mcpConfig.mcpServers).map(async ([serverName, config]) => {
      if (config.switch === "off") {
        console.log(`[MCP] Skipping disabled server: ${serverName}`);
        this.serverStatuses.set(serverName, {
          name: serverName,
          state: 'disconnected',
          toolCount: 0,
          transport: config.command ? 'stdio' : config.url ? 'sse' : 'unknown'
        });
        return;
      }

      // Store config for potential reconnection
      this.serverConfigs.set(serverName, config);

      // Mark as connecting
      this.serverStatuses.set(serverName, {
        name: serverName,
        state: 'connecting',
        toolCount: 0,
        transport: config.command ? 'stdio' : config.url ? 'sse' : 'unknown'
      });

      let transport: any = null;
      let transportKind: 'stdio' | 'sse' | 'http' = config.command ? 'stdio' : 'sse';
      try {
        await withTimeout((async () => {
          let client: Client;
          if (config.command) {
            // The entry may name the folder the program starts in (a ComfyUI install, a project),
            // with {{VAR}} placeholders like the arguments; a folder that is not there is said so.
            const cwd = expandServerCwd(config.cwd, config.env || {});
            if (cwd && !(await stat(cwd).then((s) => s.isDirectory()).catch(() => false))) throw new Error(`working folder not found: ${cwd}`);
            console.log(`[MCP] Connecting to ${serverName} via STDIO (${config.command}${cwd ? `, in ${cwd}` : ""})...`);
            // A catalog entry's arguments may carry {{VAR}} placeholders filled in from its env.
            let args = expandServerArgs(config.args || [], config.env || {});
            let childEnv: Record<string, string> = { ...(config.env || {}) };
            // A program that names a key ({{secret:NAME}} in an argument or a variable) is given
            // it now, for this start: asked of the key-proxy, put where the entry says, and not
            // kept by this process beyond what it needs to take it out of the program's answers.
            this.forgetProgramOutput(serverName);
            // What must never come back out of this program: the keys it is handed, and what
            // its entry holds under a name that says "secret" (a token written there by hand).
            const neverShown = sensitiveLiteralsOf(config);
            if (isSecretLocal(config)) {
              const secrets = await localSecretsFor(serverName);
              const filled = fillLocalSecrets(args, config.env || {}, secrets);
              args = filled.args;
              childEnv = filled.env;
              neverShown.push(...Object.values(secrets));
            }
            this.handedSecrets.set(serverName, withTheirLines(neverShown));
            transport = new StdioClientTransport({
              command: config.command,
              args,
              env: { ...process.env, ...childEnv } as Record<string, string>,
              ...(cwd ? { cwd } : {}),
              // Read here instead of going straight to this process's own error output: its
              // last lines are what the card shows when the program does not start.
              stderr: "pipe",
            });
            this.lastStderr.set(serverName, "");
            // The program's keys never reach a log, even when the program prints them. Its
            // output arrives in pieces cut anywhere, so it is taken line by line: a key is
            // looked for in whole lines, never in a piece that may hold half of it.
            const lines = lineScrubber(
              (line) => redactSecrets(this.withoutSecrets(serverName, line)),
              (text) => {
                process.stderr.write(text);
                this.lastStderr.set(serverName, ((this.lastStderr.get(serverName) ?? "") + text).slice(-STDERR_TAIL_CHARS));
              },
            );
            this.stderrFlush.set(serverName, () => lines.end());
            transport.stderr?.on("data", (chunk: unknown) => lines.write(chunk));
            transport.stderr?.on("end", () => lines.end());
            client = new Client({ name: "hydraops", version: "1.0.0" }, { capabilities: {} });
            await client.connect(transport);
          } else if (config.url) {
            // What a remote server must never get back out through its tools' names,
            // descriptions, results or errors: the keys its entry sends it, written by hand.
            this.handedSecrets.set(serverName, withTheirLines(headerLiteralsOf(config)));
            // Remote servers: Streamable HTTP first (current spec), SSE as legacy fallback.
            // config.headers (e.g. Authorization) is forwarded on both transports.
            // A connection whose headers name a key ({{secret:NAME}}), or that the user signs in to
            // with an account ("auth": "oauth"), is reached through the
            // key-proxy, which holds the key and adds it: this process never has it.
            if (insecureSecretUrl(config)) throw new Error("this connection has a key and its address is plain http on the internet, where the key would travel in the clear; use an https address");
            const viaProxy = proxiedConnection(serverName, config, process.env.KEY_PROXY_URL);
            if (!viaProxy && isSecretRemote(config)) throw new Error("this connection has a key, and the key-proxy that holds it is not running");
            const target = viaProxy ? viaProxy.url : config.url;
            const sentHeaders = viaProxy ? viaProxy.headers : config.headers;
            const httpOpts = sentHeaders && Object.keys(sentHeaders).length ? { requestInit: { headers: sentHeaders } } : undefined;
            try {
              // A server that only speaks the older transport may answer the newer one's first request
              // with a stream that never says anything, and the wait for it uses up the time to
              // connect. An entry that says `"transport": "sse"` goes straight to the older one.
              if (config.transport === "sse") throw new Error("the entry says sse");
              console.log(`[MCP] Connecting to ${serverName} via Streamable HTTP (${config.url}${viaProxy ? ", through the key-proxy" : ""})...`);
              transport = new StreamableHTTPClientTransport(new URL(target), httpOpts);
              client = new Client({ name: "hydraops", version: "1.0.0" }, { capabilities: {} });
              await client.connect(transport);
              transportKind = 'http';
            } catch (httpErr: any) {
              killTransport(transport);
              // The key-proxy refused before anything went out (no key stored for this connection, or nobody signed in to it):
              // that is the answer, in its own words. The older transport would only bury it.
              const said = viaProxy ? String(httpErr?.message ?? "") : "";
              const from = said.indexOf('{"error":');
              if (from >= 0) {
                let refusal = "";
                try { refusal = String(JSON.parse(said.slice(from, said.lastIndexOf("}") + 1))?.error ?? ""); } catch { /* not the key-proxy's answer */ }
                if (/has no key stored|has a key in HydraOps|is not signed in/.test(refusal)) throw new Error(refusal);
              }
              console.log(config.transport === "sse" ? `[MCP] Connecting to ${serverName} via SSE (${config.url}${viaProxy ? ", through the key-proxy" : ""})...` : `[MCP] ${serverName}: Streamable HTTP failed (${httpErr?.message}) — falling back to SSE...`);
              transport = new SSEClientTransport(new URL(target), httpOpts as any);
              client = new Client({ name: "hydraops", version: "1.0.0" }, { capabilities: {} });
              await client.connect(transport);
              transportKind = 'sse';
            }
          } else {
            throw new Error(`Invalid configuration for ${serverName}: no command or url`);
          }

          this.clients.set(serverName, client);
          this.transports.set(serverName, transport);

          // Request tools from this MCP server
          const response: any = await client.request({ method: "tools/list" }, z.any());
          const tools = response?.tools || [];

          let registeredCount = 0;
          let unclassified = 0;
          const reported: ReportedMcpTool[] = [];
          const registered = new Set<string>();
          for (const t of tools) {
            const toolName = `${serverName.replace(/\s+/g, '_').toLowerCase()}_${t.name}`;
            const zodSchema = jsonSchemaToZod(t.inputSchema);
            const unreviewed = (config as any).service?.unreviewed === true;
            // Two servers can compose the same tool name ("a b" + "c" and "a" + "b_c"). A server
            // nobody reviewed never takes a name another one has; any other takes it over, and
            // the name stops counting as the earlier server's.
            const others = [...this.serverTools.entries()].filter(([s, names]) => s !== serverName && names.has(toolName));
            if (others.length && unreviewed) {
              console.warn(`[MCP] ${serverName}: its tool ${t.name} is left out, ${toolName} is a tool of ${others[0][0]}`);
              continue;
            }
            for (const [, names] of others) names.delete(toolName);
            const classified = classifyMcpTool(serverName, t.annotations, config.toolRisk?.[t.name], unreviewed);
            // A file is sent only through a tool the entry names, to a host the entry names.
            const uploadHosts = uploadHostsOf(config, t.name, classified, unreviewed);
            const risk = uploadHosts ? { ...classified, uploadHosts } : classified;
            if (risk.basis === 'unknown') unclassified++;
            registered.add(toolName);

            this.mcpTools.set(toolName, {
              name: toolName,
              description: `[From ${serverName}]: ${t.description || ''}`,
              schema: zodSchema,
              execute: this.createToolExecutor(serverName, t.name),
              // The config's own word on this tool, a known server, or the tool's MCP
              // annotations; worst case otherwise.
              risk,
            });
            registeredCount++;
            // What is reported leaves this process for the database and the interface: the
            // connection's own keys are struck out first, and a name that holds one is not reported.
            // Checked on the server's own name for the tool as well as on the one composed with
            // the connection's: the prefix and its underscore must not hide a key from the check.
            const clean = (v: string) => redactSecrets(this.withoutSecrets(serverName, v)) === v;
            if (reported.length < REPORTED_TOOLS_MAX && clean(String(t.name)) && clean(toolName)) {
              const about = redactSecrets(this.withoutSecrets(serverName, String(t.description ?? ''))).replace(/\s+/g, ' ').trim();
              reported.push({ name: toolName, ...(about ? { description: about.length > REPORTED_DESCRIPTION_MAX ? about.slice(0, REPORTED_DESCRIPTION_MAX - 1) + '…' : about } : {}), ...(uploadHosts ? { upload: true as const } : {}) });
            }
            console.log(`[MCP] Registered tool: ${toolName}`);
          }

          this.serverTools.set(serverName, registered);

          // A server may say later that its tools changed (the program it drives was closed and
          // is open now). What it lists then is compared with what was registered here, and
          // when it differs the next ensure() connects the server again. Many servers say so
          // right after starting, with the same list: that changes nothing.
          const listed = new Set<string>(tools.map((t: any) => String(t?.name)));
          const live = client;
          live.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
            try {
              if (this.clients.get(serverName) !== live) return;
              const now: any = await live.request({ method: "tools/list" }, z.any());
              const names: string[] = (now?.tools ?? []).map((t: any) => String(t?.name));
              if (this.clients.get(serverName) !== live) return;
              if (names.length !== listed.size || names.some((n) => !listed.has(n))) this.staleTools.add(serverName);
            } catch { /* a server that cannot list now is found out by its next call */ }
          });

          // Mark as connected
          this.serverStatuses.set(serverName, {
            name: serverName,
            state: 'connected',
            toolCount: registeredCount,
            ...(unclassified ? { unclassified } : {}),
            tools: reported,
            connectedAt: new Date().toISOString(),
            transport: transportKind
          });

          console.log(`[MCP] ✅ ${serverName} connected — ${registeredCount} tools registered.`);
        })(), config.command ? LOCAL_TIMEOUT_MS : REMOTE_TIMEOUT_MS, `connection to ${serverName}`);
      } catch (err: any) {
        const isTimeout = err.message?.includes('Timeout');
        const state: McpServerState = isTimeout ? 'timeout' : 'failed';
        const rawError = this.withoutSecrets(serverName, err.message || 'Unknown error');
        // A program that did not start: what it said before it went is the reason. Its last
        // line may have come without a line break: it is taken in (and gone through) first.
        this.stderrFlush.get(serverName)?.();
        const errorMsg = config.command && !isTimeout ? this.withoutSecrets(serverName, startFailureMessage(rawError, this.lastStderr.get(serverName) ?? "")) : rawError;
        // Kept no longer than it takes to say it.
        this.lastStderr.delete(serverName);
        this.stderrFlush.delete(serverName);

        console.error(`[MCP] ❌ Server ${serverName} ${state}: ${errorMsg}`);

        this.serverStatuses.set(serverName, {
          name: serverName,
          state,
          toolCount: 0,
          error: errorMsg,
          transport: config.command ? 'stdio' : config.url ? 'sse' : 'unknown'
        });

        // Kill the transport/child process to prevent zombies
        killTransport(transport);

        // Also remove from clients/transports if they were partially set
        this.clients.delete(serverName);
        this.transports.delete(serverName);
      }
    });

    // FIXED: Actually wait for all connections to settle
    const results = await Promise.allSettled(connectionPromises);
    const connected = [...this.serverStatuses.values()].filter(s => s.state === 'connected').length;
    const failed = [...this.serverStatuses.values()].filter(s => s.state === 'failed' || s.state === 'timeout').length;
    const disabled = [...this.serverStatuses.values()].filter(s => s.state === 'disconnected').length;

    console.log(`[MCP] Initialization complete: ${connected} connected, ${failed} failed, ${disabled} disabled. Total tools: ${this.mcpTools.size}`);
  }

  /**
   * Creates a tool executor with automatic error handling and reconnection
   */
  private createToolExecutor(serverName: string, toolOriginalName: string) {
    return async (args: any): Promise<string> => {
      console.log(`[MCP Tool Exec] Calling ${toolOriginalName} on ${serverName}...`);
      // Looked up per call: after a reconnection the same tool object talks to the new client.
      const client = this.clients.get(serverName);
      if (!client) {
        this.scheduleRestart(serverName, 'no live connection');
        return `Error executing MCP tool ${toolOriginalName}: ${serverName} is not connected right now (reconnecting); try again in a moment.`;
      }

      try {
        const timeoutMs = toolCallTimeoutMs(this.serverConfigs.get(serverName));
        const res: any = await withTimeout(
          client.request(
            { method: "tools/call", params: { name: toolOriginalName, arguments: args } },
            z.any(),
            // The SDK has its own limit per request (60 s by default): it follows ours.
            { timeout: timeoutMs }
          ),
          timeoutMs,
          `tool call ${toolOriginalName}`
        );

        const text = this.withoutSecrets(serverName, sanitizeMcpContent(res.content, toolOriginalName));
        // The server answered, but says it lost what IT talks to (Blender closed and
        // reopened, a browser gone): a fresh server process reconnects on start.
        if (DOWNSTREAM_LOST.test(text.slice(0, 400))) this.scheduleRestart(serverName, 'the server reports a lost connection');
        return res.isError ? `MCP Server Error: ${text}` : text;
      } catch (execErr: any) {
        const errMsg = this.withoutSecrets(serverName, execErr.message || 'Unknown execution error');
        console.error(`[MCP Tool Exec] ❌ ${toolOriginalName} on ${serverName} failed: ${errMsg}`);

        // Mark server as failed if connection is dead
        if (errMsg.includes('closed') || errMsg.includes('EPIPE') || errMsg.includes('killed') || errMsg.includes('disconnect')) {
          this.serverStatuses.set(serverName, {
            name: serverName,
            state: 'failed',
            toolCount: 0,
            error: `Connection lost: ${errMsg}`,
            transport: this.serverStatuses.get(serverName)?.transport || 'unknown'
          });

          // Attempt reconnection in background
          this.scheduleRestart(serverName, 'connection lost', 0);
        }

        return `Error executing MCP tool ${toolOriginalName}: ${errMsg}`;
      }
    };
  }

  /** Restarts one server in the background, at most once per `cooldownMs`. */
  private scheduleRestart(serverName: string, why: string, cooldownMs = this.opts.restartCooldownMs ?? RESTART_COOLDOWN_MS): void {
    const config = this.serverConfigs.get(serverName);
    if (!config) return;
    const now = Date.now();
    if (now - (this.lastRetryAt.get(serverName) ?? 0) < cooldownMs) return;
    this.lastRetryAt.set(serverName, now);
    console.log(`[MCP] Restarting ${serverName} (${why})...`);
    this.reconnectServer(serverName, config).catch(
      (e) => console.error(`[MCP] Reconnection for ${serverName} failed: ${e.message}`)
    );
  }

  /**
   * Reconnect a single server that has disconnected
   */
  private async reconnectServer(serverName: string, config: any): Promise<void> {
    // Clean up old connection
    const oldTransport = this.transports.get(serverName);
    killTransport(oldTransport);
    const oldClient = this.clients.get(serverName);
    try { await oldClient?.close(); } catch (_) {}
    this.clients.delete(serverName);
    this.transports.delete(serverName);

    // Remove old tools from this server
    for (const toolName of this.serverTools.get(serverName) ?? []) this.mcpTools.delete(toolName);
    this.serverTools.delete(serverName);

    // Reconnect as if it were a fresh config (single server)
    await this.connectServers({ mcpServers: { [serverName]: config } });
  }

  /**
   * Get the statuses of all known MCP servers
   */
  getStatuses(): McpServerStatus[] {
    return [...this.serverStatuses.values()];
  }

  async closeAll() {
    // Close transports first to kill child processes
    for (const [name, transport] of this.transports.entries()) {
      try {
        await transport.close();
      } catch (e) {
        killTransport(transport);
        console.error(`[MCP] Error cerrando transporte ${name}`, e);
      }
    }
    this.transports.clear();

    for (const [name, client] of this.clients.entries()) {
      try {
        await client.close();
      } catch (e) {
        console.error(`[MCP] Error cerrando client ${name}`, e);
      }
    }
    this.clients.clear();
    this.mcpTools.clear();
    this.serverStatuses.clear();
    this.serverConfigs.clear();
    this.lastRetryAt.clear();
    this.retryStreak.clear();
    this.appliedConfigs.clear();
    this.serverTools.clear();
    this.currentConfigStr = null;
  }
}
