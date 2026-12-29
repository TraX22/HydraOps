/**
 * connections.ts — the keys of the connections (MCP servers reached over HTTP).
 *
 * A worker asks for `/connection/<server>`; the request goes to the address that connection's
 * entry gives, with the headers that carry its key filled in from the key store. Which
 * connections exist, where each one is and which headers it takes is read from a file the
 * API writes next to the key store (see @hydraops/config connection-secrets.ts): this
 * process never takes an address or a header name from the request itself.
 *
 * - Only the connection's own address is reached: no path can be added to it, and a redirect
 *   is handed back, never followed, so the key cannot be sent anywhere else.
 * - What the caller sends as Authorization, a key header or a cookie is dropped.
 * - On that route a key is never returned: it is only ever put in the outgoing request.
 *
 * A program HydraOps starts on this computer cannot be reached that way: it has to be given
 * its key. `/connection-secrets/<server>` is the one place a key is handed over, and only
 *  - for a connection registered as such a program (never a provider's key, never the key
 *    of a connection reached by a URL),
 *  - to a caller that shows the token this process wrote at start in a file only the user
 *    can read (another user of the machine, or a page in a browser, cannot),
 *  - and only the keys that program's entry names.
 * The key is saved under the program it was typed for, so an entry changed to run something
 * else gets none.
 */
import http from "node:http";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import {
  CONNECTIONS_REGISTRY_FILE, CONNECTION_ROUTE, KeystoreError, PROXY_TOKEN_FILE, PROXY_TOKEN_HEADER, keyStoreDir, parseConnectionRegistry, parseLocalConnectionRegistry,
  readStore, resolveConnectionHeaders, resolveLocalSecrets, writePrivateFile, type ConnectionRegistry, type LocalConnectionRegistry,
} from "@hydraops/config";
import { fetchForCaller, relayBody, secretSpellings, withoutKeys, answerWithoutKeys } from "./upstream.js";
import { accessTokenFor, pruneSignIns } from "./connection-signin.js";

const REGISTRY_PATH = path.join(keyStoreDir, CONNECTIONS_REGISTRY_FILE);
// An MCP message is small; a tool's arguments can carry a file. Far under the model routes' limit.
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** What the caller sends that must not travel on: the request's plumbing and anything that authenticates. */
const DROPPED_REQUEST_HEADERS = new Set([
  "host", "connection", "content-length", "transfer-encoding", "keep-alive", "accept-encoding", "upgrade", "te", "trailer",
  "authorization", "proxy-authorization", "cookie", "x-api-key", "x-goog-api-key", "x-subscription-token",
]);
const DROPPED_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie"]);

let cache: { mtimeMs: number; registry: ConnectionRegistry; local: LocalConnectionRegistry } = { mtimeMs: -1, registry: {}, local: {} };
let complaint = "";
async function loadRegistries(): Promise<{ registry: ConnectionRegistry; local: LocalConnectionRegistry }> {
  try {
    const st = await stat(REGISTRY_PATH);
    if (st.mtimeMs !== cache.mtimeMs) {
      const raw = await readStore(REGISTRY_PATH);
      cache = { mtimeMs: st.mtimeMs, registry: parseConnectionRegistry(raw), local: parseLocalConnectionRegistry(raw) };
      complaint = "";
      // A sign-in whose connection was removed, renamed or moved to another host is forgotten.
      await pruneSignIns(cache.registry).catch(() => {});
    }
  } catch (e) {
    if (e instanceof KeystoreError) {
      // Undecryptable is not "no connections": keep what was read before and say so once.
      if (complaint !== e.message) { complaint = e.message; console.error(`[key-proxy] ${e.message}`); }
      return cache;
    }
    cache = { mtimeMs: -1, registry: {}, local: {} };
  }
  return cache;
}
/** The connections the API registered, as they are now. */
export const loadRegistry = async (): Promise<ConnectionRegistry> => (await loadRegistries()).registry;

// The older MCP transport (SSE). The client opens a stream at the connection's address, and the
// server's first event, `endpoint`, names another path of the same server where the client must
// post its messages. That path needs the key too, so it is reached here as
// `/connection/<server>/~<path>`: only a path that server announced on its own stream, only on
// the origin the entry gives, and only for as long as this process runs. Nothing else under a
// connection's address is forwarded.
const SUBPATH_MARK = "/~";
const MAX_ANNOUNCED = 64;
const announced = new Map<string, Set<string>>();
/** Notes the path a server announced; null for one that is not on the connection's own origin. */
function announce(name: string, connectionUrl: string, data: string): URL | null {
  let u: URL;
  try { u = new URL(data, connectionUrl); } catch { return null; }
  if (u.origin !== new URL(connectionUrl).origin) return null;
  const set = announced.get(name) ?? new Set<string>();
  // The newest are the ones in use: when there are too many, the oldest go.
  set.delete(u.pathname); set.add(u.pathname);
  while (set.size > MAX_ANNOUNCED) set.delete(set.values().next().value as string);
  announced.set(name, set);
  return u;
}
/**
 * Relays an SSE stream, with each `endpoint` event's address rewritten to this proxy's route
 * for it. Events are small text lines; a line is rewritten whole or not at all.
 */
function relayEventStream(res: http.ServerResponse, upstream: Response, name: string, connectionUrl: string): void {
  if (!upstream.body) { res.end(); return; }
  const reader = (upstream.body as any).getReader() as { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
  const decoder = new TextDecoder();
  let carry = "";
  let event = "";
  const line = (text: string): string => {
    const bare = text.replace(/\r$/, "");
    if (!bare) { event = ""; return text; }
    if (bare.startsWith("event:")) { event = bare.slice(6).trim(); return text; }
    if (event === "endpoint" && bare.startsWith("data:")) {
      const u = announce(name, connectionUrl, bare.slice(5).trim());
      // An address elsewhere is not passed on: the client would send its messages there.
      return u ? `data: ${CONNECTION_ROUTE}${encodeURIComponent(name)}${SUBPATH_MARK}${u.pathname}${u.search}` : "data: ";
    }
    return text;
  };
  res.on("close", () => { reader.cancel().catch(() => {}); });
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        carry += decoder.decode(value, { stream: true });
        if (carry.length > 1024 * 1024) { carry = ""; break; }
        const at = carry.lastIndexOf("\n");
        if (at < 0) continue;
        const whole = carry.slice(0, at).split("\n").map(line).join("\n") + "\n";
        carry = carry.slice(at + 1);
        res.write(whole);
      }
    } catch { /* either side ended early */ }
    res.end();
  })();
}

// ─── The token that asking for a program's key takes ──────────────────────────

let proxyToken: string | null = null;

/**
 * Makes this run's token and writes it where only the user can read it. Called once at start.
 * Without it (the file could not be written) no key is ever handed over: the route says so.
 */
export async function startProxyToken(): Promise<void> {
  const token = randomBytes(32).toString("hex");
  try {
    await writePrivateFile(path.join(keyStoreDir, PROXY_TOKEN_FILE), token + "\n");
    proxyToken = token;
  } catch (e: any) {
    proxyToken = null;
    console.error(`[key-proxy] could not write ${PROXY_TOKEN_FILE}; the keys of the programs HydraOps starts will not be handed over: ${e?.message ?? e}`);
  }
}

/** True when the caller showed this run's token (compared in constant time, by digest). */
function showsToken(req: http.IncomingMessage): boolean {
  const given = req.headers[PROXY_TOKEN_HEADER];
  if (!proxyToken || typeof given !== "string" || !given) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given.trim()), digest(proxyToken));
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Answers `/connection/<server>[?query]`. `rest` is what follows `/connection/` in the request's
 * address; `keys` is the key store as it is now.
 */
export async function proxyConnection(req: http.IncomingMessage, res: http.ServerResponse, rest: string, keys: Record<string, string>): Promise<void> {
  const q = rest.indexOf("?");
  const whole = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q + 1) : "";
  // The connection's own address, or a path its server announced for its messages (the older
  // transport): `<server>/~<path>`. Nothing else under it: a name with a slash is not a name.
  const mark = whole.indexOf(SUBPATH_MARK + "/");
  const namePart = mark >= 0 ? whole.slice(0, mark) : whole;
  const subPath = mark >= 0 ? whole.slice(mark + SUBPATH_MARK.length) : "";
  if (!namePart || namePart.includes("/")) return sendJson(res, 404, { error: "Unknown connection path" });
  let name: string;
  try { name = decodeURIComponent(namePart); } catch { return sendJson(res, 400, { error: "Invalid connection name" }); }
  const registry = await loadRegistry();
  const connection = Object.prototype.hasOwnProperty.call(registry, name) ? registry[name] : undefined;
  if (!connection) return sendJson(res, 404, { error: `No connection named '${name}' has a key in HydraOps.` });

  const resolved = resolveConnectionHeaders(name, connection, keys);
  if ("missing" in resolved) {
    return sendJson(res, 401, { error: `The connection '${name}' has no key stored (${resolved.missing}). Add it in HydraOps, in Add-ons, on the connection's card.` });
  }

  // A connection the user signs in to: the permission goes in the request as a key would,
  // renewed first when it is about to expire, and once more if the service refuses it.
  let renewed: (() => Promise<Record<string, string> | null>) | undefined;
  if (connection.signIn) {
    // The sign-in is this connection's Authorization: one the entry's headers name does not travel with it.
    const own = Object.fromEntries(Object.entries(resolved.headers).filter(([h]) => h.toLowerCase() !== "authorization"));
    const bearer = (token: string) => ({ ...own, Authorization: `Bearer ${token}` });
    const token = await accessTokenFor(name, connection);
    if (!token) return sendJson(res, 401, { error: `The connection '${name}' is not signed in. Sign in to it in HydraOps, in Add-ons, on the connection's card.` });
    resolved.headers = bearer(token);
    renewed = async () => { const next = await accessTokenFor(name, connection, true); return next && next !== token ? bearer(next) : null; };
  }

  if (subPath) {
    if (!announced.get(name)?.has(subPath)) return sendJson(res, 404, { error: "Unknown connection path" });
    const sub = new URL(connection.url);
    sub.pathname = subPath; sub.search = query; sub.hash = "";
    // Said again where the key is about to go: the same origin as the entry, the path as announced.
    if (sub.origin !== new URL(connection.url).origin || sub.pathname !== subPath) return sendJson(res, 404, { error: "Unknown connection path" });
    return forwardWithKey(req, res, sub.href, resolved.headers, undefined, renewed, resolved.secrets);
  }
  const target = new URL(connection.url);
  // The caller's query is kept only when the entry's address has none of its own.
  if (query && !target.search) target.search = query;
  await forwardWithKey(req, res, target.href, resolved.headers, { name, url: connection.url }, renewed, resolved.secrets);
}

/**
 * Sends the caller's request on to `target` with `keyed` (the headers that carry a key) put
 * in it, and the answer back. What the caller sent to authenticate is dropped, and a
 * redirect is handed back, never followed: the key goes to `target` and nowhere else.
 */
export async function forwardWithKey(
  req: http.IncomingMessage, res: http.ServerResponse, target: string, keyed: Record<string, string>, stream?: { name: string; url: string },
  // For a sign-in: the headers with a renewed permission, asked for once when the service answers 401; null when there is none.
  renewed?: () => Promise<Record<string, string> | null>,
  // The stored values those headers were filled with, each by itself (see resolveConnectionHeaders).
  secrets: string[] = [],
): Promise<void> {
  const resolved = { headers: keyed };
  const headers: Record<string, string> = {};
  for (const [h, value] of Object.entries(req.headers)) {
    if (typeof value === "string" && !DROPPED_REQUEST_HEADERS.has(h.toLowerCase())) headers[h] = value;
  }
  // The connection's own headers win over anything the caller sent under the same name.
  for (const h of Object.keys(headers)) if (Object.keys(resolved.headers).some((k) => k.toLowerCase() === h.toLowerCase())) delete headers[h];
  Object.assign(headers, resolved.headers);

  const init: RequestInit = { method: req.method, headers, redirect: "manual" };
  if (req.method && !["GET", "HEAD"].includes(req.method)) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY_BYTES) return sendJson(res, 413, { error: `Request body over ${MAX_BODY_BYTES / 1024 / 1024} MB` });
      chunks.push(c as Buffer);
    }
    init.body = Buffer.concat(chunks);
  }

  let upstream = await fetchForCaller(res, target, init);
  // Every key this request carried, a renewed one included: none of them goes back in the answer.
  const sent: Record<string, string>[] = [keyed, Object.fromEntries(secrets.map((v, i) => [`secret-${i}`, v]))];
  if (upstream.status === 401 && renewed) {
    const again = await renewed().catch(() => null);
    if (again) {
      sent.push(again);
      await upstream.body?.cancel().catch(() => {});
      for (const h of Object.keys(headers)) if (Object.keys(again).some((k) => k.toLowerCase() === h.toLowerCase())) delete headers[h];
      Object.assign(headers, again);
      upstream = await fetchForCaller(res, target, init);
    }
  }
  const spellings = secretSpellings(...sent);
  const out: Record<string, string> = {};
  upstream.headers.forEach((value, h) => {
    // A redirect's address is the service's own business: handed back, never followed with the key.
    if (!DROPPED_RESPONSE_HEADERS.has(h.toLowerCase())) out[h] = withoutKeys(value, spellings);
  });
  res.writeHead(upstream.status, out);
  const ok = upstream.ok; const type = upstream.headers.get("content-type") ?? "";
  upstream = answerWithoutKeys(upstream, spellings);
  // The stream a client opens with GET may be the older transport's: its `endpoint` event is rewritten.
  if (stream && req.method === "GET" && ok && /^text\/event-stream\b/i.test(type)) return relayEventStream(res, upstream, stream.name, stream.url);
  relayBody(res, upstream);
}

/**
 * Answers `POST /connection-secrets/<server>`: the keys the program of that connection is
 * started with. `rest` is what follows `/connection-secrets/`; `keys` is the key store now.
 */
export async function handLocalSecrets(req: http.IncomingMessage, res: http.ServerResponse, rest: string, keys: Record<string, string>): Promise<void> {
  const noStore = { "content-type": "application/json", "cache-control": "no-store" };
  const send = (status: number, body: unknown) => { res.writeHead(status, noStore); res.end(JSON.stringify(body)); };
  // A browser page cannot set this header on a request to another origin, and cannot read the file.
  if (req.method !== "POST") return send(405, { error: "Use POST" });
  if (!proxyToken) return send(503, { error: "The key-proxy has no token for this run; the keys of local connections cannot be handed over." });
  if (!showsToken(req)) return send(401, { error: "Not allowed" });
  const namePart = rest.replace(/\?.*$/, "");
  if (!namePart || namePart.includes("/")) return send(404, { error: "Unknown connection path" });
  let name: string;
  try { name = decodeURIComponent(namePart); } catch { return send(400, { error: "Invalid connection name" }); }
  const { local } = await loadRegistries();
  const connection = Object.prototype.hasOwnProperty.call(local, name) ? local[name] : undefined;
  if (!connection) return send(404, { error: `No connection named '${name}' is a program with a key in HydraOps.` });
  const resolved = resolveLocalSecrets(name, connection, keys);
  if ("missing" in resolved) return send(404, { error: `The connection '${name}' has no key stored (${resolved.missing}). Add it in HydraOps, in Add-ons, on the connection's card.` });
  console.log(`[key-proxy] connection '${name}': ${Object.keys(resolved.secrets).length} key(s) handed to start its program`);
  send(200, { secrets: resolved.secrets });
}
