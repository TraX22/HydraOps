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
 * This covers the connections reached over HTTP. A program HydraOps starts itself would have
 * to be handed the key, which the key-proxy never does for anyone; such an entry with a
 * `{{secret:…}}` in it is refused, with the reason, instead of being started with the
 * placeholder as its key.
 *
 * Two rules keep a key from going where it was not meant to:
 *  - A key belongs to one connection at one address. Its name in the key store is made from
 *    the connection's exact name and the origin of its address, so a connection whose name
 *    only looks like another's, or whose address was changed to another host, has no key.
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
}
export type ConnectionRegistry = Record<string, RegisteredConnection>;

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
  const id = createHash("sha256").update(`${String(server)}\n${originOf(url)}`).digest("hex").slice(0, 16).toUpperCase();
  return `MCP__${slug}_${id}__${secret}`;
}
/** Whether a name in the key store is a connection's secret. */
export const isConnectionKeyName = (name: string): boolean => /^MCP__[A-Z0-9_]+_[0-9A-F]{16}__[A-Z][A-Z0-9_]{0,63}$/.test(name);

/** A host on this computer or the local network: where plain http does not cross the internet. */
function isLocalNetworkHost(hostname: string): boolean {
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

/** True for an entry reached over HTTP whose headers name a secret: it goes through the key-proxy. */
export function isSecretRemote(entry: unknown): boolean {
  return isMap(entry) && typeof entry.url === "string" && !entry.command && Object.keys(secretHeadersOf(entry)).length > 0;
}

/** The secrets named where they cannot be honoured: in the entry of a program HydraOps starts. */
export function localSecretRefs(entry: unknown): string[] {
  if (!isMap(entry) || typeof entry.command !== "string") return [];
  const texts: unknown[] = [entry.cwd, ...(Array.isArray(entry.args) ? entry.args : []), ...(isMap(entry.env) ? Object.values(entry.env) : []), ...(isMap(entry.headers) ? Object.values(entry.headers) : [])];
  const out: string[] = [];
  for (const t of texts) for (const n of secretRefsIn(t)) if (!out.includes(n)) out.push(n);
  return out;
}

/**
 * The secrets of an entry, for the interface: the ones its headers name, each with what its
 * `secrets` map says about it (a label, where to get it, whether the service works without).
 */
export function connectionSecretsOf(entry: unknown): ConnectionSecretInfo[] {
  if (!isSecretRemote(entry)) return [];
  const declared = isMap((entry as any).secrets) ? ((entry as any).secrets as Record<string, unknown>) : {};
  const names: string[] = [];
  for (const value of Object.values(secretHeadersOf(entry))) for (const n of secretRefsIn(value)) if (!names.includes(n)) names.push(n);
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
    out[name] = { url: url.href, headers: secretHeadersOf(entry), optional: connectionSecretsOf(entry).filter((s) => s.optional).map((s) => s.name) };
  }
  return out;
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
    out[name] = { url: url.href, headers, optional: Array.isArray(v.optional) ? v.optional.filter((x): x is string => typeof x === "string" && SECRET_NAME_RE.test(x)) : [] };
  }
  return out;
}

/**
 * The headers a connection's request goes out with, its secrets filled in from the key store.
 * A header whose secret is not stored is dropped when that secret is optional; otherwise the
 * request cannot be made, and `missing` says which key the user has yet to give.
 */
export function resolveConnectionHeaders(server: string, connection: RegisteredConnection, keys: Record<string, string | undefined>): { headers: Record<string, string> } | { missing: string } {
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(connection.headers)) {
    let lacking: string | null = null;
    let required: string | null = null;
    const value = template.replace(SECRET_REF_RE, (_m, secret: string) => {
      const stored = String(keys[connectionKeyName(server, connection.url, secret)] ?? "").trim();
      if (stored) return stored;
      lacking = secret;
      if (!connection.optional.includes(secret)) required = secret;
      return "";
    });
    if (required) return { missing: required };
    if (lacking) continue;
    // A key with a line break in it would end the header and start another.
    if (/[\u0000-\u001f\u007f]/.test(value)) return { missing: secretRefsIn(template)[0] ?? "" };
    headers[name] = value;
  }
  return { headers };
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
