/**
 * connection-secrets.ts — the keys of the connections (MCP servers), kept out of their
 * configuration.
 *
 * A connection's entry lives in the database, shows whole in the "Edit JSON" box, travels in
 * the backups and is read by the workers. A key written there is a key in all those places.
 * So an entry names its key instead of holding it: a header's value carries
 * `{{secret:CONTEXT7_API_KEY}}`, the key itself is saved in the encrypted key store, and the
 * key-proxy puts it in the request, to the address that entry gives and to no other. The
 * worker connects through the key-proxy and never has the key.
 *
 * A program HydraOps starts itself (an entry with a `command`) cannot be reached that way:
 * it has to be given its key, as a variable or an argument. For those, and only for those,
 * the key-proxy hands the key over, to whoever shows the token it wrote at start in a file
 * only the user can read. The worker asks for it when it starts the program, puts it in the
 * program's environment or arguments and keeps it nowhere. That program then has the key, as
 * it must; nothing else of HydraOps does.
 *
 * Two rules keep a key from going where it was not meant to:
 *  - A key belongs to one connection at one address. Its name in the key store is made from
 *    the connection's exact name and the origin of its address, so a connection whose name
 *    only looks like another's, or whose address was changed to another host, has no key.
 *    For a program it is made from the command, its arguments, its folder and the names of
 *    its variables: change what is run and the key typed for the other program is not its.
 *  - A key does not travel in the clear over the internet. The address must be https, or
 *    plain http to this computer or the local network (a Home Assistant at home).
 *
 * Shared by the API (which writes the registry the key-proxy reads), the workers and the
 * key-proxy, so the three agree on the names.
 */
import { createHash } from "node:crypto";

/** A secret's name, as an environment variable is written. */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_REF_RE = /\{\{secret:([A-Z][A-Z0-9_]{0,63})\}\}/g;
/** An HTTP header name (RFC 9110 token). */
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** Headers a connection's entry cannot set: the request's own plumbing. */
const FORBIDDEN_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "proxy-authorization", "accept-encoding"]);
const HEADER_VALUE_MAX = 600;

/** The file, next to the key store, where the API tells the key-proxy which connections have keys. */
export const CONNECTIONS_REGISTRY_FILE = "connections.json";
/** The key-proxy's path for a connection: `<proxy>/connection/<server name, URL-encoded>`. */
export const CONNECTION_ROUTE = "/connection/";
/** The key-proxy's path that hands a started program its keys: `<proxy>/connection-secrets/<server name>`. */
export const LOCAL_SECRETS_ROUTE = "/connection-secrets/";
/** The file, next to the key store, with the token that route asks for (written anew at each start of the key-proxy). */
export const PROXY_TOKEN_FILE = "proxy.token";
/** The header the token travels in. */
export const PROXY_TOKEN_HEADER = "x-hydra-proxy-token";

export interface ConnectionSecretInfo {
  name: string;
  /** What the field is called in the interface; the name when absent. */
  label?: string;
  /** Where the user gets the key. */
  helpUrl?: string;
  /** The service also answers without it: a missing key drops its header instead of failing. */
  optional?: boolean;
}

/** One connection as the key-proxy needs it: where it is, and the headers that carry a key. */
export interface RegisteredConnection {
  url: string;
  headers: Record<string, string>;
  optional: string[];
  /** The user signs in to it with an account (see isSignInRemote); `scope` when the entry asks for one. */
  signIn?: true;
  scope?: string;
}
export type ConnectionRegistry = Record<string, RegisteredConnection>;

/** A program HydraOps starts, as the key-proxy needs it: which program (see localBinding) and the keys it takes. */
export interface RegisteredLocalConnection {
  local: string;
  secrets: string[];
  optional: string[];
}
export type LocalConnectionRegistry = Record<string, RegisteredLocalConnection>;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The secrets a text names, in order, each once. */
export function secretRefsIn(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const out: string[] = [];
  for (const m of value.matchAll(SECRET_REF_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Whether a header may be set from a connection's entry. */
export function isConnectionHeaderName(name: unknown): name is string {
  return typeof name === "string" && HEADER_NAME_RE.test(name) && !FORBIDDEN_HEADERS.has(name.toLowerCase());
}

/** Whether a header's value is one a connection's entry may carry (one line, of a sane length). */
export function isConnectionHeaderValue(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= HEADER_VALUE_MAX && !/[\u0000-\u001f\u007f]/.test(value);
}

/** The origin of an address (scheme, host and port), or "" for what is not one. */
function originOf(url: unknown): string {
  try { return new URL(String(url)).origin.toLowerCase(); } catch { return ""; }
}

/**
 * The name a connection's secret is saved under in the key store. The readable part is only
 * for whoever looks at the store; what tells two connections apart is the hash of the exact
 * name and of the address's origin. "My Server" and "my-server" get different names, and so
 * does one connection before and after its address moves to another host.
 */
export function connectionKeyName(server: string, url: unknown, secret: string): string {
  // The readable part, built one character at a time: runs of anything else become one "_",
  // none at either end. (No pattern runs over the name, however long or odd it is.)
  let slug = "";
  for (const ch of String(server).slice(0, 200).toUpperCase()) {
    if ((ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9")) slug += ch;
    else if (slug && !slug.endsWith("_")) slug += "_";
    if (slug.length >= 24) break;
  }
  if (slug.endsWith("_")) slug = slug.slice(0, -1);
  if (!slug) slug = "CONNECTION";
  // `url` is the connection's address, or what localBinding gives for a program ("cmd:…").
  const where = typeof url === "string" && url.startsWith("cmd:") ? url : originOf(url);
  const id = createHash("sha256").update(`${String(server)}\n${where}`).digest("hex").slice(0, 16).toUpperCase();
  return `MCP__${slug}_${id}__${secret}`;
}
/** Whether a name in the key store is a connection's secret. */
export const isConnectionKeyName = (name: string): boolean => /^MCP__[A-Z0-9_]+_[0-9A-F]{16}__[A-Z][A-Z0-9_]{0,63}$/.test(name);

/** A host on this computer or the local network: where plain http does not cross the internet. */
export function isLocalNetworkHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  // A single-label name (no dot) is a machine of the local network.
  if (/^[a-z0-9-]+$/.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

/**
 * Why an address cannot be given a key, or null when it can: "not_http" for another kind of
 * address, "cleartext" for plain http to a host on the internet.
 */
export function secretUrlProblem(url: unknown): "not_http" | "cleartext" | null {
  let u: URL;
  try { u = new URL(String(url)); } catch { return "not_http"; }
  if (u.protocol === "https:") return null;
  if (u.protocol !== "http:") return "not_http";
  return isLocalNetworkHost(u.hostname) ? null : "cleartext";
}

/** An entry that names a key and whose address may not carry one. */
export function insecureSecretUrl(entry: unknown): "not_http" | "cleartext" | null {
  return isSecretRemote(entry) ? secretUrlProblem((entry as any).url) : null;
}

/** The headers of an entry that name a secret (the others stay with the worker). */
function secretHeadersOf(entry: unknown): Record<string, string> {
  const headers = isMap(entry) && isMap(entry.headers) ? entry.headers : {};
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (isConnectionHeaderName(name) && isConnectionHeaderValue(value) && secretRefsIn(value).length) out[name] = value;
  }
  return out;
}

/**
 * True for an entry reached over HTTP that the user signs in to with an account, in a browser
 * (`"auth": "oauth"`), instead of typing a key. The permission that sign-in gives is a
 * credential like a key: the key-proxy keeps it, renews it and puts it in the request, and
 * the worker reaches the connection through the key-proxy (see apps/key-proxy
 * connection-signin.ts).
 */
export function isSignInRemote(entry: unknown): boolean {
  return isMap(entry) && typeof entry.url === "string" && !entry.command && entry.auth === "oauth";
}

/** The permissions a sign-in entry asks for, when it names them: a short list of plain words. */
export function signInScopeOf(entry: unknown): string | undefined {
  const scope = isMap(entry) && typeof entry.scope === "string" ? entry.scope.trim() : "";
  return scope && scope.length <= 600 && /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(scope) ? scope : undefined;
}

/**
 * What a connection's sign-in is kept under by the key-proxy: its exact name and the origin of
 * its address, as for a key. A connection renamed or moved to another host has no sign-in.
 */
export function signInId(server: string, url: unknown): string {
  return createHash("sha256").update(`${String(server)}\n${originOf(url)}`).digest("hex").slice(0, 32);
}

/** True for an entry reached over HTTP that carries a credential (a key its headers name, or a sign-in): it goes through the key-proxy. */
export function isSecretRemote(entry: unknown): boolean {
  return isMap(entry) && typeof entry.url === "string" && !entry.command && (Object.keys(secretHeadersOf(entry)).length > 0 || isSignInRemote(entry));
}

/** The secrets the entry of a program HydraOps starts names, in its arguments and its variables. */
export function localSecretRefs(entry: unknown): string[] {
  if (!isMap(entry) || typeof entry.command !== "string") return [];
  const texts: unknown[] = [...(Array.isArray(entry.args) ? entry.args : []), ...(isMap(entry.env) ? Object.values(entry.env) : [])];
  const out: string[] = [];
  for (const t of texts) for (const n of secretRefsIn(t)) if (!out.includes(n)) out.push(n);
  return out;
}

/** True for a program HydraOps starts whose arguments or variables name a secret. */
export function isSecretLocal(entry: unknown): boolean {
  return localSecretRefs(entry).length > 0;
}

/**
 * What identifies the program a key was typed for: the command, its arguments, the folder it
 * starts in and the names of its variables (their values are the user's to change: a port, a
 * host). A key is saved under this, so an entry changed to run something else has no key.
 */
export function localBinding(entry: unknown): string {
  const e = isMap(entry) ? entry : {};
  const args = Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === "string") : [];
  const envNames = isMap(e.env) ? Object.keys(e.env).sort() : [];
  const what = JSON.stringify([String(e.command ?? ""), args, typeof e.cwd === "string" ? e.cwd : null, envNames]);
  return `cmd:${createHash("sha256").update(what).digest("hex").slice(0, 32)}`;
}

/** What a connection's keys are saved under: its address, or its program. Null for an entry that takes no key. */
export function connectionBinding(entry: unknown): string | null {
  if (isSecretLocal(entry)) return localBinding(entry);
  if (isSecretRemote(entry)) return String((entry as any).url);
  return null;
}

/**
 * The secrets of an entry, for the interface: the ones its headers name, each with what its
 * `secrets` map says about it (a label, where to get it, whether the service works without).
 */
export function connectionSecretsOf(entry: unknown): ConnectionSecretInfo[] {
  const local = isSecretLocal(entry);
  if (!local && !isSecretRemote(entry)) return [];
  const declared = isMap((entry as any).secrets) ? ((entry as any).secrets as Record<string, unknown>) : {};
  const names: string[] = local ? localSecretRefs(entry) : [];
  if (!local) for (const value of Object.values(secretHeadersOf(entry))) for (const n of secretRefsIn(value)) if (!names.includes(n)) names.push(n);
  return names.map((name) => {
    const d = isMap(declared[name]) ? (declared[name] as Record<string, unknown>) : {};
    const label = typeof d.label === "string" ? d.label.trim().slice(0, 80) : "";
    const helpUrl = typeof d.helpUrl === "string" && /^https:\/\//.test(d.helpUrl) ? d.helpUrl.slice(0, 300) : "";
    return { name, ...(label ? { label } : {}), ...(helpUrl ? { helpUrl } : {}), ...(d.optional === true ? { optional: true } : {}) };
  });
}

/** What the key-proxy is told: every connection over HTTP that has a key, by its name. */
export function connectionRegistry(mcpConfig: unknown): ConnectionRegistry {
  const servers = isMap(mcpConfig) && isMap(mcpConfig.mcpServers) ? mcpConfig.mcpServers : {};
  const out: ConnectionRegistry = {};
  for (const [name, entry] of Object.entries(servers)) {
    if (!isSecretRemote(entry)) continue;
    // A key is never sent in the clear over the internet: such an entry is not registered at all.
    if (secretUrlProblem((entry as any).url)) continue;
    const url = new URL(String((entry as any).url));
    const scope = signInScopeOf(entry);
    out[name] = {
      url: url.href, headers: secretHeadersOf(entry), optional: connectionSecretsOf(entry).filter((s) => s.optional).map((s) => s.name),
      ...(isSignInRemote(entry) ? { signIn: true as const, ...(scope ? { scope } : {}) } : {}),
    };
  }
  return out;
}

/** What the key-proxy is told of the programs HydraOps starts that take a key: which program, and which keys. */
export function localConnectionRegistry(mcpConfig: unknown): LocalConnectionRegistry {
  const servers = isMap(mcpConfig) && isMap(mcpConfig.mcpServers) ? mcpConfig.mcpServers : {};
  const out: LocalConnectionRegistry = {};
  for (const [name, entry] of Object.entries(servers)) {
    if (!isSecretLocal(entry)) continue;
    const secrets = connectionSecretsOf(entry);
    out[name] = { local: localBinding(entry), secrets: secrets.map((x) => x.name), optional: secrets.filter((x) => x.optional).map((x) => x.name) };
  }
  return out;
}

/** Reads the programs of a registry written by another process: what does not look like one is left out. */
export function parseLocalConnectionRegistry(raw: unknown): LocalConnectionRegistry {
  const out: LocalConnectionRegistry = {};
  if (!isMap(raw)) return out;
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && SECRET_NAME_RE.test(x)) : []);
  for (const [name, v] of Object.entries(raw)) {
    if (!isMap(v) || typeof v.local !== "string" || !/^cmd:[0-9a-f]{32}$/.test(v.local)) continue;
    out[name] = { local: v.local, secrets: names(v.secrets), optional: names(v.optional) };
  }
  return out;
}

/**
 * The keys a program is started with, from the key store. An optional one that is not stored
 * is left out; a required one that is not makes the answer `missing`, with its name.
 */
export function resolveLocalSecrets(server: string, connection: RegisteredLocalConnection, keys: Record<string, string | undefined>): { secrets: Record<string, string> } | { missing: string } {
  const secrets: Record<string, string> = {};
  for (const name of connection.secrets) {
    const stored = String(keys[connectionKeyName(server, connection.local, name)] ?? "").trim();
    if (stored) secrets[name] = stored;
    else if (!connection.optional.includes(name)) return { missing: name };
  }
  return { secrets };
}

/**
 * A program's arguments and variables with its keys filled in. An argument whose key is not
 * there (an optional one the user did not give) is dropped, with the flag before it when
 * there is one (`--api-key {{secret:API_KEY}}` goes whole); a variable in that case is left
 * out. `args` are the arguments once their own `{{VAR}}` placeholders were filled.
 */
export function fillLocalSecrets(args: string[], env: Record<string, unknown>, secrets: Record<string, string>): { args: string[]; env: Record<string, string> } {
  const fill = (text: string): string | null => {
    let lacking = false;
    const value = text.replace(SECRET_REF_RE, (_m, name: string) => {
      if (Object.prototype.hasOwnProperty.call(secrets, name)) return secrets[name];
      lacking = true;
      return "";
    });
    return lacking ? null : value;
  };
  const outArgs: string[] = [];
  for (const arg of args) {
    if (!secretRefsIn(arg).length) { outArgs.push(arg); continue; }
    const value = fill(arg);
    if (value === null) { if (outArgs.length && outArgs[outArgs.length - 1].startsWith("-")) outArgs.pop(); continue; }
    outArgs.push(value);
  }
  const outEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== "string") continue;
    if (!secretRefsIn(v).length) { outEnv[k] = v; continue; }
    const value = fill(v);
    if (value !== null) outEnv[k] = value;
  }
  return { args: outArgs, env: outEnv };
}

/** Reads a registry written by another process: what does not look like one is left out. */
export function parseConnectionRegistry(raw: unknown): ConnectionRegistry {
  const out: ConnectionRegistry = {};
  if (!isMap(raw)) return out;
  for (const [name, v] of Object.entries(raw)) {
    if (!isMap(v) || typeof v.url !== "string" || !isMap(v.headers)) continue;
    if (secretUrlProblem(v.url)) continue;
    const url = new URL(v.url);
    const headers: Record<string, string> = {};
    for (const [h, value] of Object.entries(v.headers)) if (isConnectionHeaderName(h) && isConnectionHeaderValue(value)) headers[h] = value;
    const scope = signInScopeOf(v);
    out[name] = {
      url: url.href, headers, optional: Array.isArray(v.optional) ? v.optional.filter((x): x is string => typeof x === "string" && SECRET_NAME_RE.test(x)) : [],
      ...(v.signIn === true ? { signIn: true as const, ...(scope ? { scope } : {}) } : {}),
    };
  }
  return out;
}

/**
 * The headers a connection's request goes out with, its secrets filled in from the key store.
 * A header whose secret is not stored is dropped when that secret is optional; otherwise the
 * request cannot be made, and `missing` says which key the user has yet to give.
 */
export function resolveConnectionHeaders(
  server: string, connection: RegisteredConnection, keys: Record<string, string | undefined>,
  // What a key is saved under: a connection's by default; an add-on's service gives its own (see addon-services.ts).
  keyName: (server: string, url: string, secret: string) => string = connectionKeyName,
  // `secrets` are the stored values put into those headers, each by itself: a header may hold
  // a key inside other text (`token=…; v=2`), and whoever must recognize the key needs it bare.
): { headers: Record<string, string>; secrets: string[] } | { missing: string } {
  const headers: Record<string, string> = {};
  const secrets: string[] = [];
  for (const [name, template] of Object.entries(connection.headers)) {
    const used: string[] = [];
    let lacking: string | null = null;
    let required: string | null = null;
    const value = template.replace(SECRET_REF_RE, (_m, secret: string) => {
      const stored = String(keys[keyName(server, connection.url, secret)] ?? "").trim();
      if (stored) { used.push(stored); return stored; }
      lacking = secret;
      if (!connection.optional.includes(secret)) required = secret;
      return "";
    });
    if (required) return { missing: required };
    if (lacking) continue;
    // A key with a line break in it would end the header and start another.
    if (/[\u0000-\u001f\u007f]/.test(value)) return { missing: secretRefsIn(template)[0] ?? "" };
    headers[name] = value;
    for (const u of used) if (!secrets.includes(u)) secrets.push(u);
  }
  return { headers, secrets };
}

/**
 * How a worker reaches a connection that has a key: at the key-proxy, with only the headers
 * that carry none. Null for a connection without a key, which is reached as it always was.
 */
export function proxiedConnection(server: string, entry: unknown, proxyBase: string | undefined): { url: string; headers: Record<string, string> } | null {
  if (!isSecretRemote(entry) || secretUrlProblem((entry as any).url)) return null;
  const base = String(proxyBase ?? "").trim().replace(/\/$/, "");
  if (!base) return null;
  const withKey = secretHeadersOf(entry);
  const all = isMap((entry as any).headers) ? ((entry as any).headers as Record<string, unknown>) : {};
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(all)) if (!(name in withKey) && typeof value === "string") headers[name] = value;
  return { url: `${base}${CONNECTION_ROUTE}${encodeURIComponent(server)}`, headers };
}
