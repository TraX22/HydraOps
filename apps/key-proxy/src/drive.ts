/**
 * drive.ts — the user's Google Drive accounts.
 *
 * They are signed in to with the OAuth client the Gmail card uses (the user's own, see
 * gmail.ts), and kept apart from the Gmail accounts: their own file (drive.json next to
 * keys.json, 0600), their own tokens, their own permission. How far an account reaches is
 * chosen when it is connected, and Google is asked for that and nothing more:
 *
 *   own   only the files HydraOps itself creates (drive.file);
 *   read  the whole Drive, to read;
 *   full  the whole Drive, to read and write.
 *
 * Forgetting an account does not revoke it at Google: the permission there is one for the
 * account and the whole project, so revoking it would cut off Gmail too.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { KeystoreError, keyStoreDir, readStore, writeStore } from "@hydraops/config";
import { GoogleError, REAUTH_CODES, authBase, checkRedirectUri, fromApi, readBody, registerService, sendJson, tokenRequest, whoAmI } from "./google-client.js";
import { googleClient } from "./gmail.js";
import { GoogleMcpError, type GoogleAnswer } from "./google-mcp.js";
import { DriveParamError, isReadOp, isWriteOp, probe, readOp, writeOp } from "./drive-mcp.js";
import { gwscliStatus, install, remove, updateAvailable } from "./gwscli.js";
import { createSheet, editRead, editWrite, isEditRead, isEditWrite } from "./drive-edit.js";

const SIGNIN_TIMEOUT_MS = 10 * 60_000;
const REFRESH_AHEAD_MS = 5 * 60_000;
/** For a call that may move a large file: the token has to last until it is done. */
const TRANSFER_AHEAD_MS = 25 * 60_000;
export const STORE_FILE = path.join(keyStoreDir, "drive.json");

export const LEVELS = ["own", "read", "full"] as const;
export type DriveLevel = (typeof LEVELS)[number];
const isLevel = (v: unknown): v is DriveLevel => LEVELS.includes(v as DriveLevel);
const G = "https://www.googleapis.com/auth/";
const SCOPE: Record<DriveLevel, string> = { own: `${G}drive.file`, read: `${G}drive.readonly`, full: `${G}drive` };
/** Whether what Google granted reaches a level: the whole Drive covers the other two. */
const covers = (scopes: string[], level: DriveLevel): boolean => scopes.includes(SCOPE.full) || scopes.includes(SCOPE[level]);

export interface DriveAccount {
  /** Google's stable account id, the same one the Gmail accounts have. */
  id: string; email: string; name: string; avatar?: string;
  level: DriveLevel; scopes: string[];
  status: "connected" | "reauth";
  accessToken?: string; expiresAt?: number; refreshToken?: string;
  connectedAt: string; refreshedAt?: string;
  /** Why Google's server refused the account, in its words, while it does. */
  refused?: string;
}
interface Store { version: 1; accounts: DriveAccount[] }
/** What leaves this process: who is connected, never a token. */
export type DriveAccountStatus = Pick<DriveAccount, "id" | "email" | "name" | "avatar" | "level" | "status" | "connectedAt" | "refused">;

let cache: Store | null = null;
async function load(): Promise<Store> {
  if (cache) return cache;
  try {
    const raw = await readStore<Store>(STORE_FILE);
    if (raw && raw.version === 1 && Array.isArray(raw.accounts)) cache = raw;
  } catch (e) {
    if (e instanceof KeystoreError) throw e; // undecryptable is not "no store": never start over on top of it
  }
  cache ??= { version: 1, accounts: [] };
  return cache;
}
async function save(store: Store): Promise<void> { cache = store; await writeStore(STORE_FILE, store); }
async function patch(id: string, change: Partial<DriveAccount>): Promise<void> {
  const s = await load();
  await save({ ...s, accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...change } : a)) });
}
/** Test hooks: forget the cached store, or delete the file. */
export function resetDriveCache(): void { cache = null; }
export async function forgetDrive(): Promise<void> { cancelConnect(); cache = null; lastError = undefined; await unlink(STORE_FILE).catch(() => {}); }
export const hasAccounts = async (): Promise<boolean> => (await load()).accounts.length > 0;
registerService("drive", async (id) => (await load()).accounts.some((a) => a.id === id && a.status === "connected"));

// ─── Connecting an account ──────────────────────────────────────────────────

interface Pending { state: string; verifier: string; url: string; expiresAt: number; timer: NodeJS.Timeout; redirect: string; level: DriveLevel; only?: string }
let pending: Pending | null = null;
let finishing: Pending | null = null;
let lastError: string | undefined;
export function cancelConnect(): void { if (pending) { clearTimeout(pending.timer); pending = null; } }

/** Starts a sign-in for a level. `only`: the account it must be, when one already connected changes its level. */
export async function startConnect(level: unknown, redirect: string, only?: string): Promise<{ url: string; expiresAt: string; level: DriveLevel }> {
  const client = await googleClient();
  if (!client.clientId || !client.clientSecret) throw new GoogleError("app_not_configured", "Set the Google OAuth client's id and secret first.");
  if (!isLevel(level)) throw new GoogleError("bad_level", `An account is connected as ${LEVELS.join(", ")}.`);
  const account = only ? (await load()).accounts.find((a) => a.id === only) : undefined;
  if (only && !account) throw new GoogleError("no_such_account", "That account is not connected.", 404);
  const redirectUri = checkRedirectUri(redirect);
  cancelConnect();
  lastError = undefined;
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(`${authBase()}/o/oauth2/v2/auth`);
  url.search = new URLSearchParams({
    response_type: "code", client_id: client.clientId, redirect_uri: redirectUri,
    scope: ["openid", "email", "profile", SCOPE[level]].join(" "), state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    access_type: "offline", prompt: "consent",
    // This token reaches Drive at this level and nothing else: not Gmail, not a wider level granted before.
    include_granted_scopes: "false",
    ...(account ? { login_hint: account.email } : {}),
  }).toString();
  const expiresAt = Date.now() + SIGNIN_TIMEOUT_MS;
  const timer = setTimeout(() => { lastError = "The sign-in expired: nobody finished it in the browser within 10 minutes."; cancelConnect(); }, SIGNIN_TIMEOUT_MS);
  timer.unref?.();
  pending = { state, verifier, url: url.toString(), expiresAt, timer, redirect: redirectUri, level, only };
  console.log(`[key-proxy] drive: account sign-in started (${level})`);
  return { url: pending.url, expiresAt: new Date(expiresAt).toISOString(), level };
}

export async function finishConnect(code: string, state: string): Promise<DriveAccountStatus> {
  const p = pending;
  const got = Buffer.from(String(state || "")), want = Buffer.from(p?.state ?? "");
  if (!p || !got.length || got.length !== want.length || !timingSafeEqual(got, want)) throw new GoogleError("state_mismatch", "That address does not belong to the sign-in in progress: start again from HydraOps.");
  if (!code) throw new GoogleError("no_code", "Google sent no authorisation code; start again.");
  cancelConnect();
  finishing = p;
  try {
    const data = await tokenRequest(await googleClient(), { grant_type: "authorization_code", code, redirect_uri: p.redirect, code_verifier: p.verifier });
    const scopes = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : [];
    if (!covers(scopes, p.level)) throw new GoogleError("scope_missing", "Google did not grant access to Drive; connect again and tick the permission HydraOps asks for.");
    const who = await whoAmI(data.access_token);
    const previous = (await load()).accounts.find((a) => a.id === who.id);
    if (p.only && p.only !== who.id) throw new GoogleError("other_account", `That sign-in was for another account, and ${who.email} answered it; start again and choose the right one.`);
    const refreshToken = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined;
    // An older token is not kept in its place: it may be of another level.
    if (!refreshToken) throw new GoogleError("no_refresh_token", "Google sent no refresh token; connect the account again.");
    const account: DriveAccount = { ...who, level: p.level, scopes, status: "connected", accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000, refreshToken, connectedAt: new Date().toISOString() };
    const s = await load();
    await save({ ...s, accounts: previous ? s.accounts.map((a) => (a.id === who.id ? account : a)) : [...s.accounts, account] });
    console.log(`[key-proxy] drive: connected ${who.email} (${p.level})`);
    // Asked now, so that a project without the Drive MCP API is told here and not in a chat.
    await check(who.id).catch(() => {});
    return publicAccount((await load()).accounts.find((a) => a.id === who.id) ?? account);
  } catch (e: any) {
    lastError = e instanceof GoogleError ? e.message : "The account could not be connected; try again.";
    console.error(`[key-proxy] drive: sign-in failed: ${e instanceof GoogleError ? e.message : e?.message ?? e}`);
    throw e instanceof GoogleError ? e : new GoogleError("connect_failed", lastError, 502);
  } finally {
    if (finishing === p) finishing = null;
  }
}

/** Forgets an account's tokens. Nothing is revoked at Google (see the top of this file). */
export async function disconnect(id: string): Promise<void> {
  const s = await load();
  const account = s.accounts.find((a) => a.id === id);
  if (!account) throw new GoogleError("no_such_account", "That account is not connected.", 404);
  await save({ ...s, accounts: s.accounts.filter((a) => a.id !== id) });
  console.log(`[key-proxy] drive: disconnected ${account.email}`);
}

// ─── Tokens ─────────────────────────────────────────────────────────────────

const expired = (email: string) => new GoogleError("drive_reauth_required", `The connection of ${email} to Drive expired: connect it again in Tools → Google Drive.`, 401);
const refreshing = new Map<string, Promise<string>>();
async function accessToken(id: string, aheadMs = REFRESH_AHEAD_MS): Promise<string> {
  const account = (await load()).accounts.find((a) => a.id === id);
  if (!account) throw new GoogleError("no_such_account", "That Drive account is not connected.", 404);
  if (account.status === "reauth" || !account.accessToken || !account.refreshToken) throw expired(account.email);
  if ((account.expiresAt ?? 0) - Date.now() > aheadMs) return account.accessToken;
  let job = refreshing.get(id);
  if (!job) {
    const used = account.refreshToken;
    job = (async () => {
      // A sign-in that finished meanwhile has newer tokens: what this refresh learns is not written over them.
      const same = async () => (await load()).accounts.find((a) => a.id === id)?.refreshToken === used;
      try {
        const data = await tokenRequest(await googleClient(), { grant_type: "refresh_token", refresh_token: used });
        if (await same()) await patch(id, { accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000, ...(typeof data.refresh_token === "string" && data.refresh_token ? { refreshToken: data.refresh_token } : {}), refreshedAt: new Date().toISOString() });
        return data.access_token as string;
      } catch (e: any) {
        if (e instanceof GoogleError && REAUTH_CODES.has(e.code)) {
          if (await same()) await patch(id, { status: "reauth", accessToken: undefined, expiresAt: undefined, refreshToken: undefined });
          console.warn(`[key-proxy] drive: refresh rejected for ${account.email} (${e.code}); sign-in required again`);
          throw expired(account.email);
        }
        throw e instanceof GoogleError ? e : new GoogleError("refresh_failed", `The Google token could not be refreshed: ${e?.message ?? e}`, 503);
      } finally { refreshing.delete(id); }
    })();
    refreshing.set(id, job);
  }
  return job;
}

// ─── The operations ─────────────────────────────────────────────────────────

/** The server's refusal of an account stays on its row of the card until the server takes it. */
async function noteRefusal(id: string, why: string | undefined): Promise<void> {
  const account = (await load()).accounts.find((a) => a.id === id);
  if (account && account.refused !== why) await patch(id, { refused: why });
}
async function check(id: string): Promise<void> {
  try { await probe(await accessToken(id)); await noteRefusal(id, undefined); }
  catch (e) { if (e instanceof GoogleMcpError && e.kind === "refused") await noteRefusal(id, e.message.slice(0, 300)); throw e; }
}
/**
 * One operation as one account. Whether a writing one was approved is the API's to know: it
 * takes them through a door of their own (see drive.ts there). `answer`: what the user chose
 * when Google asked about this very call; without it, a question comes back as `google_confirmation`.
 * `signal` stops a large file on its way.
 */
export async function callOp(id: string, op: unknown, params: unknown, answer?: GoogleAnswer, signal?: AbortSignal): Promise<{ op: string; body: any }> {
  const writes = isWriteOp(op) || isEditWrite(op);
  if (!writes && !isReadOp(op) && !isEditRead(op)) throw new GoogleError("unknown_op", `"${String(op).slice(0, 40)}" is not a Drive operation HydraOps performs.`);
  const account = (await load()).accounts.find((a) => a.id === id);
  if (!account) throw new GoogleError("no_such_account", "That Drive account is not connected.", 404);
  if (writes && account.level === "read") throw new GoogleError("read_only", `${account.email} is connected to read only. The user changes how far it reaches in Tools → Google Drive.`, 403);
  const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  const token = await accessToken(id, op === "download" || (writes && p.source) ? TRANSFER_AHEAD_MS : undefined);
  try {
    const body = op === "create" && p.kind === "sheet" ? await createSheet(token, p, account.email, answer) : isWriteOp(op) ? await writeOp(token, op, p, account.email, answer, signal) : isEditWrite(op) ? await editWrite(token, op, p, account.email, answer)
      : isEditRead(op) ? await editRead(token, op, p) : await readOp(token, op, p, account.email, signal);
    await noteRefusal(id, undefined);
    if (writes) console.log(`[key-proxy] drive: ${op} as ${account.email}${answer ? `; the user answered Google's question with ${answer.choice}` : ""}`);
    return { op, body };
  } catch (e) {
    if (e instanceof DriveParamError) throw new GoogleError(e.code, e.message, e.code === "too_large" ? 413 : 400);
    if (!(e instanceof GoogleMcpError)) throw e;
    if (e.kind === "needs_confirmation") {
      const asks = new GoogleError("google_confirmation", e.message, 409);
      asks.question = e.question;
      throw asks;
    }
    if (writes && e.timedOut) throw new GoogleError("mcp_unreachable", `Google's server did not answer in time, so it is not known whether this was done. Look in the Drive of ${account.email} before trying again.`, 503);
    if (e.kind === "refused") {
      await noteRefusal(id, e.message.slice(0, 300));
      throw new GoogleError("mcp_refused", `Google's Drive MCP server refused ${account.email}: ${e.message.slice(0, 200)} The user sees what to change in Tools → Google Drive.`, 409);
    }
    if (e.kind === "not_found" || /entity not found/i.test(e.message)) throw new GoogleError("not_found", `${account.email} has no such file in Drive${account.level === "own" ? ", or it was not created by HydraOps (this account reaches only the files HydraOps creates)" : ""}.`, 404);
    if (e.kind === "rate_limited") throw new GoogleError("rate_limited", "Google is rate limiting this for the moment; try again in a few minutes.", 429);
    throw new GoogleError(e.kind === "unreachable" ? "mcp_unreachable" : "mcp_failed", e.message, e.status);
  }
}

// ─── Status and control ─────────────────────────────────────────────────────

const publicAccount = (a: DriveAccount): DriveAccountStatus => ({ id: a.id, email: a.email, name: a.name, avatar: a.avatar, level: a.level, status: a.status, connectedAt: a.connectedAt, ...(a.refused ? { refused: a.refused } : {}) });
export async function status(): Promise<unknown> {
  const [s, client] = [await load(), await googleClient()];
  const p = pending ?? finishing;
  return {
    appConfigured: !!(client.clientId && client.clientSecret), clientId: client.clientId, accounts: s.accounts.map(publicAccount), gwscli: await gwscliStatus(),
    pending: p ? { url: p.url, expiresAt: new Date(p.expiresAt).toISOString(), level: p.level, ...(p === pending ? {} : { finishing: true }) } : null, lastError,
  };
}

/** A call may carry the text of a document to create; the API takes requests up to 1 MB. */
const CALL_MAX_BYTES = 1536 * 1024;
const answerOf = (v: any): GoogleAnswer | undefined => (typeof v?.state === "string" && v.state && typeof v?.choice === "string" && v.choice ? { state: v.state, choice: v.choice } : undefined);
/** The control endpoints under /drive/… (the API relays them; nothing here is reachable from the network). */
export async function handleControl(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, route: string): Promise<boolean> {
  try {
    if (!fromApi(req)) { sendJson(res, 403, { error: { code: "not_from_api", message: "The Drive control endpoints take JSON requests from the API only." } }); return true; }
    if (route === "/status" && req.method === "GET") { sendJson(res, 200, await status()); return true; }
    if (req.method !== "POST" || !["/connect", "/finish", "/cancel", "/disconnect", "/check", "/call", "/gwscli"].includes(route)) return false;
    const b = await readBody(req, route === "/call" ? CALL_MAX_BYTES : undefined);
    if (route === "/connect") sendJson(res, 200, await startConnect(b.level, String(b.redirectUri ?? ""), typeof b.id === "string" && b.id ? b.id : undefined));
    else if (route === "/finish") sendJson(res, 200, { ok: true, account: await finishConnect(String(b.code ?? ""), String(b.state ?? "")) });
    else if (route === "/cancel") { cancelConnect(); sendJson(res, 200, { ok: true }); }
    else if (route === "/disconnect") { await disconnect(String(b.id ?? "")); sendJson(res, 200, { ok: true }); }
    else if (route === "/check") { await check(String(b.id ?? "")).catch((e) => { if (!(e instanceof GoogleMcpError && e.kind === "refused")) throw e; }); sendJson(res, 200, { ok: true }); }
    else if (route === "/gwscli") {
      if (b.action === "check") { sendJson(res, 200, { ok: true, update: await updateAvailable() }); return true; }
      if (b.action !== "install" && b.action !== "remove") throw new GoogleError("bad_action", "gwscli is installed, checked or removed.");
      await (b.action === "install" ? install() : remove());
      sendJson(res, 200, { ok: true });
    } else {
      // Whoever asked is gone (the user stopped the task, the worker ended): a large file stops too.
      const gone = new AbortController();
      res.once("close", () => { if (!res.writableFinished) gone.abort(); });
      sendJson(res, 200, await callOp(String(b.accountId ?? ""), b.op, b.params, answerOf(b.answer), gone.signal));
    }
    return true;
  } catch (e: any) {
    const known = e instanceof GoogleError ? e : e instanceof GoogleMcpError ? new GoogleError("mcp_failed", e.message, e.status) : e instanceof DriveParamError ? new GoogleError(e.code, e.message, 409) : null;
    if (!known) console.error("[key-proxy] drive: request failed:", e?.message ?? e);
    const status = known && known.status >= 400 && known.status <= 599 ? known.status : 500;
    sendJson(res, status, { error: { code: known?.code ?? "drive_failed", message: known?.message ?? "The request to Google Drive failed.", ...(known?.question ? { question: known.question } : {}) } });
    return true;
  }
}
