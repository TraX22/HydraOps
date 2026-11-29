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
 * - A key is never returned: it is only ever put in the outgoing request.
 */
import http from "node:http";
import path from "node:path";
import { stat } from "node:fs/promises";
import { CONNECTIONS_REGISTRY_FILE, KeystoreError, keyStoreDir, parseConnectionRegistry, readStore, resolveConnectionHeaders, type ConnectionRegistry } from "@hydraops/config";
import { fetchForCaller, relayBody } from "./upstream.js";

const REGISTRY_PATH = path.join(keyStoreDir, CONNECTIONS_REGISTRY_FILE);
// An MCP message is small; a tool's arguments can carry a file. Far under the model routes' limit.
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** What the caller sends that must not travel on: the request's plumbing and anything that authenticates. */
const DROPPED_REQUEST_HEADERS = new Set([
  "host", "connection", "content-length", "transfer-encoding", "keep-alive", "accept-encoding", "upgrade", "te", "trailer",
  "authorization", "proxy-authorization", "cookie", "x-api-key", "x-goog-api-key", "x-subscription-token",
]);
const DROPPED_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie"]);

let cache: { mtimeMs: number; registry: ConnectionRegistry } = { mtimeMs: -1, registry: {} };
let complaint = "";
async function loadRegistry(): Promise<ConnectionRegistry> {
  try {
    const st = await stat(REGISTRY_PATH);
    if (st.mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs: st.mtimeMs, registry: parseConnectionRegistry(await readStore(REGISTRY_PATH)) };
      complaint = "";
    }
  } catch (e) {
    if (e instanceof KeystoreError) {
      // Undecryptable is not "no connections": keep what was read before and say so once.
      if (complaint !== e.message) { complaint = e.message; console.error(`[key-proxy] ${e.message}`); }
      return cache.registry;
    }
    cache = { mtimeMs: -1, registry: {} };
  }
  return cache.registry;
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
  const namePart = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q + 1) : "";
  // The connection's own address and nothing under it: a name with a slash is not a name.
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

  const target = new URL(connection.url);
  // The caller's query is kept only when the entry's address has none of its own.
  if (query && !target.search) target.search = query;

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

  const upstream = await fetchForCaller(res, target.href, init);
  const out: Record<string, string> = {};
  upstream.headers.forEach((value, h) => {
    // A redirect's address is the service's own business: handed back, never followed with the key.
    if (!DROPPED_RESPONSE_HEADERS.has(h.toLowerCase())) out[h] = value;
  });
  res.writeHead(upstream.status, out);
  relayBody(res, upstream);
}
