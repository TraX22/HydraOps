/**
 * connection-signin.ts — signing in to a connection (a remote MCP server) with an account.
 *
 * Some servers take no key: the user signs in on the service's own page, in a browser, and
 * the app receives a permission in their name (OAuth 2.1 as the MCP specification asks for
 * it: the server says where to sign in, the app registers itself there with no credentials
 * of its own, and the exchange is protected by PKCE). An entry that says `"auth": "oauth"`
 * is such a connection. This module owns that flow end to end, in the one process that may
 * hold credentials:
 *
 *   - discovery: the connection's address says which authorization server protects it
 *     (RFC 9728), and that server says where its endpoints are (RFC 8414);
 *   - registration: the app registers at each sign-in, as a public client whose only
 *     redirect is this machine's loopback listener (RFC 7591);
 *   - sign-in: a loopback listener on 127.0.0.1 receives the browser's callback. From
 *     another computer, the user hands over the address the browser ended on;
 *   - storage: connection-signin.json next to keys.json, encrypted like it;
 *   - use: connections.ts asks for the access token and puts it in the request. It is
 *     renewed here before it expires. No route ever returns it.
 *
 * What the server says is not trusted. Every address it names (its authorization server and
 * that server's endpoints) must be https and must not point into this computer or the local
 * network, unless the connection itself is one of the local network. Redirects are not
 * followed, and answers are read up to a small size. A name is looked up before it is asked:
 * one that resolves into this computer or the local network, or does not resolve, is refused,
 * and the request then goes to the very address that was checked.
 *
 * The authorization server must be the one it says it is: its metadata's `issuer` has to be
 * the address it was asked at, and the `iss` the browser comes back with, when there is one,
 * has to be it too (RFC 9207), so a code is never taken to another server's token address.
 *
 * The control routes change credentials, so they answer only the API: not a page in a browser.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { Agent } from "undici";
import { isLocalNetworkHost, keyStoreDir, readStore, signInId, writeStore, type RegisteredConnection } from "@hydraops/config";

export const SIGNIN_STORE_FILE = path.join(keyStoreDir, "connection-signin.json");
const CALLBACK_PATH = "/callback";
const APP_NAME = "HydraOps";
const SIGNIN_TIMEOUT_MS = 10 * 60_000;
const REFRESH_AHEAD_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 256 * 1024;

interface SignIn {
  server: string;
  /** The connection's address the permission was given for. */
  resource: string;
  issuer: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  /** When the access token stops working; absent when the server did not say. */
  expiresAt?: number;
  scope?: string;
  connectedAt?: string;
  status: "connected" | "reauth";
}
interface Store { version: 1; connections: Record<string, SignIn> }

export interface SignInStatus {
  state: "disconnected" | "signing_in" | "finishing" | "connected" | "reauth";
  connectedAt?: string;
  /** While signing in: the page to open, and until when. */
  url?: string;
  /** While signing in: the host of that page and the host that gives the permission, for the user to see. */
  pageHost?: string;
  tokenHost?: string;
  /** The host of the connection itself: it receives the permission and uses it. */
  connectionHost?: string;
  /** Any other host the sign-in involves (the authorization server's own, the one the app registers at). */
  otherHosts?: string[];
  /**
   * Some host of the sign-in is not the connection's own. A server chooses every one of them:
   * it could name a real service's sign-in and receive the permission itself. The page may be
   * opened, and its answer is taken, only after the user has seen the hosts and gone on:
   * `confirmed` says so, for this attempt.
   */
  confirmHosts?: boolean;
  confirmed?: boolean;
  /** While signing in: names the attempt these hosts are of; sent back with the confirmation. */
  attempt?: string;
  expiresAt?: string;
  error?: string;
}

export class SignInError extends Error {
  constructor(public code: string, message: string, public status = 502) { super(message); }
}

let cache: Store | null = null;
async function load(): Promise<Store> {
  if (cache) return cache;
  const raw = await readStore<Store>(SIGNIN_STORE_FILE);
  cache = raw && raw.version === 1 && raw.connections && typeof raw.connections === "object" ? raw : { version: 1, connections: {} };
  return cache;
}
async function save(store: Store): Promise<void> {
  cache = store;
  await writeStore(SIGNIN_STORE_FILE, store);
}
export function resetSignInCache(): void { cache = null; }

// One change to the store at a time, each made on the store as it is then: a renewal that
// was under way when the user signed out must not write the sign-in back.
let turn: Promise<unknown> = Promise.resolve();
function change<T>(fn: (store: Store) => Promise<T> | T): Promise<T> {
  const run = turn.then(async () => fn(await load()));
  turn = run.catch(() => {});
  return run;
}
// Raised each time a connection's sign-in is forgotten: what was started before does not save after.
const generation = new Map<string, number>();
const genOf = (id: string): number => generation.get(id) ?? 0;
const forget = (id: string): void => { generation.set(id, genOf(id) + 1); };

// ─── Requests to what the server names ────────────────────────────────────────

/** Why an address the server named cannot be used, or null. `local` is whether the connection itself is of the local network. */
export function authUrlProblem(url: unknown, local: boolean): string | null {
  let u: URL;
  try { u = new URL(String(url)); } catch { return "it is not an address"; }
  if (u.username || u.password) return "it carries a user name";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const within = isLocalNetworkHost(u.hostname) || (net.isIP(host) !== 0 && isInsideAddress(host));
  if (local) return u.protocol === "https:" || (u.protocol === "http:" && within) ? null : "it is not https";
  if (u.protocol !== "https:") return "it is not https";
  return within ? "it points into this computer or the local network" : null;
}

// Every address that is this computer, the local network or not a place on the internet at all.
const inside = new net.BlockList();
for (const [prefix, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(prefix, bits, "ipv4");
for (const [prefix, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2002::", 16]] as const) inside.addSubnet(prefix, bits, "ipv6");

/** True for an address (as text, of either family, IPv4 written inside IPv6 included) that is not a public one. One rule for what is written and for what a name resolves to. */
export function isInsideAddress(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const family = net.isIP(text);
  if (family === 4) return inside.check(text, "ipv4");
  if (family !== 6) return true;
  // IPv4 carried in IPv6 (::ffff:127.0.0.1, ::ffff:7f00:1): judged as the IPv4 address it is.
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(text);
  if (mapped) {
    const v4 = mapped[1] ?? [parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255, parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255].join(".");
    return net.isIP(v4) !== 4 || inside.check(v4, "ipv4");
  }
  return inside.check(text, "ipv6");
}

type Lookup = (hostname: string) => Promise<{ address: string }[]>;
/**
 * The public address to reach a host at, or null when it must not be reached: any of its
 * addresses is inside, or it has none. The request is then made to that address and no other.
 */
export async function publicAddressOf(hostname: string, find: Lookup = (h) => lookup(h, { all: true })): Promise<string | null> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return isInsideAddress(host) ? null : host;
  const found = await find(host).catch(() => [] as { address: string }[]);
  if (!found.length || found.some((a) => isInsideAddress(a.address))) return null;
  return found[0].address;
}

async function fetchJson(url: string, local: boolean, init: RequestInit = {}): Promise<{ status: number; headers: Headers; body: any }> {
  const problem = authUrlProblem(url, local);
  if (problem) throw new SignInError("bad_address", `The server named an address that cannot be used (${problem}).`);
  let pinned: Agent | undefined;
  if (!local) {
    const address = await publicAddressOf(new URL(url).hostname);
    if (!address) throw new SignInError("bad_address", "The server named an address that cannot be used (it points into this computer or the local network, or its name does not resolve).");
    // The connection goes to the address just checked (the name is kept for the certificate), not to whatever the name says next.
    pinned = new Agent({ connect: { lookup: (_h, _o, cb) => cb(null, [{ address, family: net.isIPv6(address) ? 6 : 4 }]) } });
  }
  try {
    return await readJson(await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), ...(pinned ? { dispatcher: pinned } : {}) } as any));
  } finally {
    void pinned?.close().catch(() => {});
  }
}
async function readJson(res: Response): Promise<{ status: number; headers: Headers; body: any }> {
  let text = "";
  if (res.body) {
    const reader = (res.body as any).getReader() as { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > MAX_ANSWER_BYTES) { await reader.cancel().catch(() => {}); break; }
      chunks.push(value);
    }
    text = Buffer.concat(chunks).toString("utf-8");
  }
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, body };
}

const isLocalConnection = (url: string): boolean => { try { return isLocalNetworkHost(new URL(url).hostname); } catch { return false; } };
const str = (v: unknown, max = 2000): string => (typeof v === "string" && v.length <= max ? v : "");

interface Discovered { issuer: string; authorize: string; token: string; register: string; scope?: string; /** The server says it sends `iss` back with the code (RFC 9207). */ issBack?: boolean }
const sameIssuer = (a: unknown, b: string): boolean => typeof a === "string" && a.replace(/\/$/, "") === b.replace(/\/$/, "");

/** Where the well-known document of `base` is, with the base's own path after it (RFC 8414 §3.1, RFC 9728 §3.1). */
function wellKnown(base: URL, name: string, withPath: boolean): string {
  const p = withPath ? base.pathname.replace(/\/$/, "") : "";
  return `${base.origin}/.well-known/${name}${p}`;
}

/** Asks the connection which authorization server protects it and that server where its endpoints are. */
export async function discover(connectionUrl: string, askedScope?: string): Promise<Discovered> {
  const local = isLocalConnection(connectionUrl);
  const resource = new URL(connectionUrl);
  // The server's own answer to a request without a permission names the document, when it does.
  let named = "";
  let challengeScope = "";
  try {
    const probe = await fetchJson(connectionUrl, local, { method: "GET", headers: { accept: "application/json, text/event-stream" } });
    const challenge = probe.headers.get("www-authenticate") ?? "";
    named = /resource_metadata="([^"]{1,2000})"/i.exec(challenge)?.[1] ?? "";
    challengeScope = /(?:^|[\s,])scope="([^"]{1,600})"/i.exec(challenge)?.[1] ?? "";
  } catch (e) { if (e instanceof SignInError && e.code === "bad_address") throw e; }
  const candidates = [named, wellKnown(resource, "oauth-protected-resource", true), wellKnown(resource, "oauth-protected-resource", false)].filter((u, i, all) => u && all.indexOf(u) === i);
  let issuer = "";
  let listedScope = "";
  for (const url of candidates) {
    // The document that describes a server is the server's own: never one on another host.
    try { if (new URL(url).origin !== resource.origin) continue; } catch { continue; }
    const doc = await fetchJson(url, local).catch(() => null);
    const servers = doc?.status === 200 && Array.isArray(doc.body?.authorization_servers) ? doc.body.authorization_servers : null;
    if (!servers) continue;
    issuer = str(servers[0]);
    if (Array.isArray(doc!.body.scopes_supported)) listedScope = doc!.body.scopes_supported.filter((x: unknown) => typeof x === "string" && /^[\x21\x23-\x5b\x5d-\x7e]{1,80}$/.test(x)).slice(0, 40).join(" ");
    break;
  }
  // An older server is its own authorization server.
  if (!issuer) issuer = resource.origin;
  const problem = authUrlProblem(issuer, local);
  if (problem) throw new SignInError("bad_address", `The server named an authorization server that cannot be used (${problem}).`);
  const base = new URL(issuer);
  const hasPath = base.pathname !== "/" && base.pathname !== "";
  const metaUrls = [
    ...(hasPath ? [wellKnown(base, "oauth-authorization-server", true), wellKnown(base, "openid-configuration", true), `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`] : []),
    wellKnown(base, "oauth-authorization-server", false), wellKnown(base, "openid-configuration", false),
  ];
  let meta: any = null;
  for (const url of metaUrls) {
    const doc = await fetchJson(url, local).catch(() => null);
    if (doc?.status === 200 && doc.body && typeof doc.body === "object" && str(doc.body.authorization_endpoint) && str(doc.body.token_endpoint)) {
      // The document must be about the server it was asked of (RFC 8414 §3.3): one that names another issuer is not used.
      if (!sameIssuer(doc.body.issuer, issuer)) throw new SignInError("issuer_mismatch", "The authorization server's description is about another server than the one it was asked at.");
      meta = doc.body; break;
    }
  }
  if (!meta) throw new SignInError("no_metadata", "The server does not say how to sign in to it (no authorization server metadata).");
  if (Array.isArray(meta.code_challenge_methods_supported) && !meta.code_challenge_methods_supported.includes("S256")) throw new SignInError("no_pkce", "The server's sign-in does not offer the protection HydraOps requires (PKCE S256).");
  const register = str(meta.registration_endpoint);
  if (!register) throw new SignInError("no_registration", "The server's sign-in asks for an app registered by hand, which HydraOps does not do yet.");
  for (const [what, url] of [["authorization", meta.authorization_endpoint], ["token", meta.token_endpoint], ["registration", register]] as const) {
    const bad = authUrlProblem(url, local);
    if (bad) throw new SignInError("bad_address", `The server named a ${what} address that cannot be used (${bad}).`);
  }
  const scope = askedScope || challengeScope || listedScope || undefined;
  return { issuer, authorize: meta.authorization_endpoint, token: meta.token_endpoint, register, ...(scope ? { scope } : {}), ...(meta.authorization_response_iss_parameter_supported === true ? { issBack: true } : {}) };
}

// ─── Sign-in ──────────────────────────────────────────────────────────────────

interface Pending {
  id: string; server: string; resource: string; found: Discovered; clientId: string; clientSecret?: string;
  state: string; verifier: string; url: string; expiresAt: number; listener: http.Server; timer: NodeJS.Timeout; redirectUri: string;
  /** The user has seen this attempt's hosts and gone on (true from the start when they are all the connection's own). */
  confirmed: boolean;
  /** Names this attempt to whoever shows its hosts; not the OAuth state, which stays here. */
  attempt: string;
}
// One sign-in at a time: each has its own listener and its own page open in the user's browser.
let pending: Pending | null = null;
let finishing: Pending | null = null;
const lastError = new Map<string, string>();

function closePending(): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.listener.close();
  pending.listener.closeAllConnections?.();
  pending = null;
}

export function cancelSignIn(server: string): void {
  if (pending?.server === server) { lastError.delete(pending.id); closePending(); }
}

async function tokenRequest(tokenEndpoint: string, local: boolean, form: Record<string, string>): Promise<any> {
  const res = await fetchJson(tokenEndpoint, local, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form).toString() });
  if (res.status !== 200 || !res.body || typeof res.body !== "object") {
    const code = str(res.body?.error, 100) || `http_${res.status}`;
    throw new SignInError(code, str(res.body?.error_description, 300) || `The sign-in server answered ${res.status}.`, res.status === 400 || res.status === 401 ? 401 : 502);
  }
  return res.body;
}

export interface SignInHosts { pageHost: string; tokenHost: string; connectionHost: string; otherHosts?: string[]; confirmHosts?: true }
/**
 * The hosts a sign-in involves, and whether any of them is not the connection's own. The
 * connection's host is the one fact the server did not choose: it is what the user added.
 */
export function hostsOf(found: { issuer: string; authorize: string; token: string; register: string }, connectionUrl: string): SignInHosts {
  const connectionHost = new URL(connectionUrl).host;
  const [issuerHost, pageHost, tokenHost, registerHost] = [found.issuer, found.authorize, found.token, found.register].map((u) => new URL(u).host);
  const shown = [pageHost, tokenHost, connectionHost];
  const otherHosts = [issuerHost, registerHost].filter((h, i, all) => !shown.includes(h) && all.indexOf(h) === i);
  const differs = [issuerHost, pageHost, tokenHost, registerHost].some((h) => h !== connectionHost);
  return { pageHost, tokenHost, connectionHost, ...(otherHosts.length ? { otherHosts } : {}), ...(differs ? { confirmHosts: true as const } : {}) };
}

/** The user saw the hosts of the sign-in in progress and went on: its page's answer is now taken. */
export function confirmSignIn(server: string, attempt: unknown): void {
  if (!pending || pending.server !== server) throw new SignInError("no_signin", "There is no sign-in in progress for this connection.", 409);
  // The confirmation is of the attempt whose hosts were shown: another one, started since, has its own to show.
  const got = Buffer.from(typeof attempt === "string" ? attempt : "");
  const want = Buffer.from(pending.attempt);
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new SignInError("another_attempt", "That is not the sign-in attempt in progress. Look at the hosts the card shows now.", 409);
  pending.confirmed = true;
}

/** Starts a sign-in to a registered connection: returns the page the user has to open. */
export async function startSignIn(server: string, connection: RegisteredConnection): Promise<{ url: string; expiresAt: string; attempt: string } & SignInHosts> {
  if (!connection.signIn) throw new SignInError("not_signin", "This connection is not one the user signs in to.", 400);
  closePending();
  const id = signInId(server, connection.url);
  lastError.delete(id);
  const local = isLocalConnection(connection.url);
  const found = await discover(connection.url, connection.scope);

  const listener = http.createServer((req, res) => onCallback(req, res));
  listener.requestTimeout = 15_000;
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen({ port: 0, host: "127.0.0.1" }, () => { listener.removeListener("error", reject); resolve(); });
  });
  const address = listener.address();
  const port = address && typeof address !== "string" ? address.port : 0;
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  try {
    // A public client: it has no secret to keep, and the exchange is protected by PKCE.
    const reg = await fetchJson(found.register, local, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_name: APP_NAME, redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(found.scope ? { scope: found.scope } : {}) }),
    });
    const clientId = str(reg.body?.client_id, 500);
    if ((reg.status !== 200 && reg.status !== 201) || !clientId) throw new SignInError("registration_failed", str(reg.body?.error_description, 300) || `The sign-in server did not register the app (${reg.status}).`);
    const clientSecret = str(reg.body?.client_secret, 500) || undefined;
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const url = new URL(found.authorize);
    for (const [k, v] of Object.entries({
      response_type: "code", client_id: clientId, redirect_uri: redirectUri, state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      // The permission is asked for this connection and no other (RFC 8707).
      resource: connection.url, ...(found.scope ? { scope: found.scope } : {}),
    })) url.searchParams.set(k, v);
    const expiresAt = Date.now() + SIGNIN_TIMEOUT_MS;
    const timer = setTimeout(() => { lastError.set(id, "The sign-in expired: nobody finished it in the browser within 10 minutes."); closePending(); }, SIGNIN_TIMEOUT_MS);
    timer.unref?.();
    const hosts = hostsOf(found, connection.url);
    pending = { id, server, resource: connection.url, found, clientId, clientSecret, state, verifier, url: url.toString(), expiresAt, listener, timer, redirectUri, confirmed: !hosts.confirmHosts, attempt: randomBytes(16).toString("hex") };
    console.log(`[key-proxy] connection '${server}': sign-in started at ${new URL(found.authorize).host}, callback on ${redirectUri}`);
    return { url: pending.url, expiresAt: new Date(expiresAt).toISOString(), attempt: pending.attempt, ...hosts };
  } catch (e) {
    listener.close();
    throw e;
  }
}

const page = (text: string) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>HydraOps</title><style>body{font:17px system-ui,sans-serif;max-width:32rem;margin:18vh auto;padding:24px;color:#1a1a2e}</style><p>${text}</p></html>`;

type Outcome = { kind: "gone" } | { kind: "mismatch" } | { kind: "declined"; reason: string } | { kind: "accepted"; p: Pending; code: string };

function judge(url: URL): Outcome {
  const p = pending;
  if (!p || url.pathname !== CALLBACK_PATH || url.host !== new URL(p.redirectUri).host) return { kind: "gone" };
  const got = Buffer.from(url.searchParams.get("state") ?? "");
  const want = Buffer.from(p.state);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { kind: "mismatch" };
  // An answer to a page the user was not shown the hosts of is not taken: nothing should have opened it.
  if (!p.confirmed) return { kind: "declined", reason: "the sign-in page was answered before its hosts were confirmed in HydraOps" };
  // The answer must come from the server the sign-in was started at: another one's code is not exchanged.
  const iss = url.searchParams.get("iss");
  if (iss !== null ? !sameIssuer(iss, p.found.issuer) : p.found.issBack === true) return { kind: "declined", reason: "the answer did not come from the server the sign-in was started at" };
  if (url.searchParams.has("error")) return { kind: "declined", reason: String(url.searchParams.get("error_description") || url.searchParams.get("error")).slice(0, 300) };
  const code = url.searchParams.get("code") || "";
  return code ? { kind: "accepted", p, code } : { kind: "declined", reason: "no code came back" };
}

function settle(outcome: Outcome): void {
  if (outcome.kind === "declined") { if (pending) lastError.set(pending.id, `The service declined the sign-in: ${outcome.reason}`); closePending(); return; }
  if (outcome.kind !== "accepted") return;
  const { p, code } = outcome;
  closePending();
  finishing = p;
  void finish(p, code).finally(() => { if (finishing === p) finishing = null; });
}

function onCallback(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.setHeader("cache-control", "no-store");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  const host = pending ? new URL(pending.redirectUri).host : "";
  let url: URL;
  try { url = new URL(req.url ?? "/", `http://${host || "127.0.0.1"}`); } catch { res.writeHead(400).end("Bad request"); return; }
  const html = (status: number, text: string) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(page(text)); };
  // The address is only this sign-in's when the browser asked this very listener for it.
  const outcome: Outcome = req.method !== "GET" || req.headers.host !== host ? { kind: "gone" } : judge(url);
  if (outcome.kind === "gone") html(404, "Este enlace ya no sirve. Volvé a HydraOps y empezá de nuevo. · This link is no longer valid: go back to HydraOps and start again.");
  else if (outcome.kind === "mismatch") html(400, "Este enlace no corresponde al inicio de sesión en curso. · This link does not match the sign-in in progress.");
  else if (outcome.kind === "declined") html(200, "No se conectó. Podés cerrar esta pestaña y volver a HydraOps. · Not connected; you can close this tab.");
  else html(200, "Listo: HydraOps está terminando de conectarse. Podés cerrar esta pestaña. · Done: HydraOps is finishing the connection; you can close this tab.");
  settle(outcome);
}

/**
 * Finishes the sign-in from the address the browser was sent to, handed over by the user:
 * for a HydraOps reached from another computer, whose browser cannot reach this machine's
 * loopback listener. Checked exactly as the browser's own request would be. The code in it
 * is useless to anyone else: the exchange needs the verifier, which never left this process.
 */
export function finishFromAddress(server: string, address: unknown): void {
  if (!pending || pending.server !== server) throw new SignInError("no_signin", "There is no sign-in in progress for this connection. Start it again and paste the address before ten minutes pass.", 409);
  let url: URL;
  try { url = new URL(String(address ?? "").trim()); } catch { throw new SignInError("not_an_address", "That is not an address. Copy the whole address of the page that failed to load, starting with http://127.0.0.1.", 400); }
  const outcome = judge(url);
  if (outcome.kind === "gone") throw new SignInError("not_this_signin", "That address is not the one this sign-in ends on. Copy the whole address of the page that failed to load after you accepted, starting with http://127.0.0.1.", 400);
  if (outcome.kind === "mismatch") throw new SignInError("not_this_signin", "That address belongs to another sign-in attempt. Use the page that failed to load in the attempt you just made.", 400);
  settle(outcome);
  if (outcome.kind === "declined") throw new SignInError("declined", `The service declined the sign-in: ${outcome.reason}`, 400);
}

function tokensInto(entry: SignIn, body: any): void {
  const access = str(body?.access_token, 8000);
  if (!access || /[\u0000-\u001f\u007f\s]/.test(access)) throw new SignInError("no_token", "The sign-in server answered without a usable permission.");
  if (body.token_type && String(body.token_type).toLowerCase() !== "bearer") throw new SignInError("token_type", "The sign-in server gave a kind of permission HydraOps cannot use.");
  entry.accessToken = access;
  // A server that rotates the renewal permission sends the new one; one that does not, none.
  const refresh = str(body.refresh_token, 8000);
  if (refresh) entry.refreshToken = refresh;
  const lasts = Number(body.expires_in);
  entry.expiresAt = Number.isFinite(lasts) && lasts > 0 ? Date.now() + Math.min(lasts, 366 * 24 * 3600) * 1000 : undefined;
  if (str(body.scope, 600)) entry.scope = body.scope;
}

async function finish(p: Pending, code: string): Promise<void> {
  const gen = genOf(p.id);
  try {
    const body = await tokenRequest(p.found.token, isLocalConnection(p.resource), {
      grant_type: "authorization_code", code, redirect_uri: p.redirectUri, client_id: p.clientId, code_verifier: p.verifier, resource: p.resource,
      ...(p.clientSecret ? { client_secret: p.clientSecret } : {}),
    });
    const entry: SignIn = { server: p.server, resource: p.resource, issuer: p.found.issuer, tokenEndpoint: p.found.token, clientId: p.clientId, ...(p.clientSecret ? { clientSecret: p.clientSecret } : {}), status: "connected", connectedAt: new Date().toISOString() };
    tokensInto(entry, body);
    const kept = await change(async (store) => {
      // Signed out, or the connection removed, while the code was being exchanged: nothing is kept.
      if (genOf(p.id) !== gen) return false;
      await save({ ...store, connections: { ...store.connections, [p.id]: entry } });
      return true;
    });
    if (!kept) return;
    lastError.delete(p.id);
    console.log(`[key-proxy] connection '${p.server}': signed in${entry.refreshToken ? "" : " (the service gave no renewal: it will ask again when the permission expires)"}`);
  } catch (e: any) {
    lastError.set(p.id, e instanceof SignInError ? e.message : "The sign-in could not be finished.");
    console.error(`[key-proxy] connection '${p.server}': the sign-in failed (${e instanceof SignInError ? e.code : "error"})`);
  }
}

// ─── Use ──────────────────────────────────────────────────────────────────────

const REAUTH_CODES = new Set(["invalid_grant", "invalid_client", "unauthorized_client", "invalid_token"]);
const refreshing = new Map<string, Promise<string | null>>();

async function refresh(id: string): Promise<string | null> {
  const running = refreshing.get(id);
  if (running) return running;
  const run = (async (): Promise<string | null> => {
    const gen = genOf(id);
    const entry = (await load()).connections[id];
    if (!entry?.refreshToken) return null;
    // Saved only if the sign-in is still the one that was renewed: not forgotten, not replaced by a new one.
    const still = (store: Store): boolean => genOf(id) === gen && store.connections[id]?.refreshToken === entry.refreshToken;
    try {
      const body = await tokenRequest(entry.tokenEndpoint, isLocalConnection(entry.resource), {
        grant_type: "refresh_token", refresh_token: entry.refreshToken, client_id: entry.clientId, resource: entry.resource,
        ...(entry.clientSecret ? { client_secret: entry.clientSecret } : {}),
      });
      const next: SignIn = { ...entry, status: "connected" };
      tokensInto(next, body);
      return await change(async (store) => {
        if (!still(store)) return null;
        await save({ ...store, connections: { ...store.connections, [id]: next } });
        return next.accessToken ?? null;
      });
    } catch (e: any) {
      // Refused for good: the user has to sign in again. Anything else (the network) may pass.
      if (e instanceof SignInError && REAUTH_CODES.has(e.code)) {
        const { accessToken: _a, refreshToken: _r, expiresAt: _e, ...kept } = entry;
        await change(async (store) => { if (still(store)) await save({ ...store, connections: { ...store.connections, [id]: { ...kept, status: "reauth" } } }); });
        console.error(`[key-proxy] connection '${entry.server}': the service no longer accepts the sign-in; the user has to sign in again`);
        return null;
      }
      throw e;
    }
  })().finally(() => refreshing.delete(id));
  refreshing.set(id, run);
  return run;
}

/**
 * The permission to put in a request to this connection, renewed first when it is about to
 * expire. Null when the user has not signed in, or has to again. `renew` asks for a new one
 * whatever its date says: the service has just refused the one in hand.
 */
export async function accessTokenFor(server: string, connection: RegisteredConnection, renew = false): Promise<string | null> {
  if (!connection.signIn) return null;
  const id = signInId(server, connection.url);
  const entry = (await load()).connections[id];
  // A sign-in belongs to one connection at one address, exactly.
  if (!entry || entry.status !== "connected" || entry.resource !== connection.url) return null;
  const stale = renew || (entry.expiresAt !== undefined && entry.expiresAt - Date.now() < REFRESH_AHEAD_MS);
  if (!stale) return entry.accessToken ?? null;
  if (!entry.refreshToken) return renew || (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) ? null : entry.accessToken ?? null;
  try { return await refresh(id); } catch { return renew ? null : entry.accessToken ?? null; }
}

export async function signInStatus(server: string, connection: RegisteredConnection): Promise<SignInStatus> {
  const id = signInId(server, connection.url);
  if (pending?.id === id) return { state: "signing_in", url: pending.url, expiresAt: new Date(pending.expiresAt).toISOString(), attempt: pending.attempt, ...hostsOf(pending.found, pending.resource), ...(pending.confirmed ? { confirmed: true } : {}) };
  if (finishing?.id === id) return { state: "finishing" };
  const entry = (await load()).connections[id];
  const error = lastError.get(id);
  if (!entry || entry.resource !== connection.url) return { state: "disconnected", ...(error ? { error } : {}) };
  return { state: entry.status, ...(entry.connectedAt ? { connectedAt: entry.connectedAt } : {}), ...(error ? { error } : {}) };
}

/** Forgets the sign-in on this computer. The service is not told: the user can end it there. */
export async function signOut(server: string, connection: RegisteredConnection): Promise<void> {
  cancelSignIn(server);
  const id = signInId(server, connection.url);
  lastError.delete(id);
  forget(id);
  const had = await change(async (store) => {
    if (!store.connections[id]) return false;
    const { [id]: _gone, ...rest } = store.connections;
    await save({ ...store, connections: rest });
    return true;
  });
  if (had) console.log(`[key-proxy] connection '${server}': sign-in forgotten`);
}

/** Forgets the sign-ins of connections that are no longer there (removed, renamed, moved to another host). */
export async function pruneSignIns(registry: Record<string, RegisteredConnection>): Promise<void> {
  const current = new Set(Object.entries(registry).filter(([, c]) => c.signIn).map(([name, c]) => signInId(name, c.url)));
  if (pending && !current.has(pending.id)) closePending();
  if (finishing && !current.has(finishing.id)) forget(finishing.id);
  const gone = await change(async (store) => {
    const kept = Object.fromEntries(Object.entries(store.connections).filter(([id]) => current.has(id)));
    const n = Object.keys(store.connections).length - Object.keys(kept).length;
    for (const id of Object.keys(store.connections)) if (!current.has(id)) forget(id);
    if (n) await save({ ...store, connections: kept });
    return n;
  }).catch(() => 0);
  if (!gone) return;
  console.log(`[key-proxy] forgot ${gone} sign-in(s) whose connection was removed, renamed or moved to another address`);
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > 16_384) return {}; chunks.push(c as Buffer); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}"); } catch { return {}; }
}

/**
 * The HTTP surface the API uses: `/connection-signin/<server>/<action>`. `rest` is what
 * follows `/connection-signin/`; `registry` is the connections the API registered. Nothing
 * here returns a permission.
 */
export async function handleSignInControl(req: http.IncomingMessage, res: http.ServerResponse, rest: string, registry: Record<string, RegisteredConnection>): Promise<void> {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  // These routes change credentials, so a request must be the API's own, not a browser's: a page
  // of another site can reach 127.0.0.1 with a bare request, but it always carries an Origin
  // (or Sec-Fetch-Site), it cannot send JSON without a preflight nothing here answers, and a
  // name it made resolve to this computer shows in Host.
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  const fromApi = req.headers.origin === undefined && req.headers["sec-fetch-site"] === undefined && ["127.0.0.1", "localhost", "[::1]"].includes(host)
    && (req.method === "GET" || String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json"));
  if (!fromApi) return send(403, { error: { code: "forbidden", message: "Not allowed" } });
  const [namePart, action = ""] = rest.replace(/\?.*$/, "").split("/");
  let server: string;
  try { server = decodeURIComponent(namePart ?? ""); } catch { return send(400, { error: { code: "bad_name", message: "Invalid connection name" } }); }
  const connection = Object.prototype.hasOwnProperty.call(registry, server) ? registry[server] : undefined;
  if (!connection?.signIn) return send(404, { error: { code: "not_found", message: `No connection named '${server}' signs in with an account.` } });
  try {
    if (action === "status" && req.method === "GET") return send(200, await signInStatus(server, connection));
    if (req.method !== "POST") return send(405, { error: { code: "method", message: "Use POST" } });
    if (action === "start") return send(200, await startSignIn(server, connection));
    if (action === "confirm") { confirmSignIn(server, (await readBody(req))?.attempt); return send(200, { ok: true }); }
    if (action === "cancel") { cancelSignIn(server); return send(200, { ok: true }); }
    if (action === "callback") { finishFromAddress(server, (await readBody(req))?.url); return send(200, { ok: true }); }
    if (action === "signout") { await signOut(server, connection); return send(200, { ok: true }); }
    return send(404, { error: { code: "unknown", message: "Unknown sign-in path" } });
  } catch (e: any) {
    const known = e instanceof SignInError;
    if (!known) console.error(`[key-proxy] connection '${server}': sign-in ${action} failed: ${e?.name ?? "error"}`);
    send(known ? e.status : 502, { error: { code: known ? e.code : "signin_failed", message: known ? e.message : "The sign-in server could not be reached." } });
  }
}
