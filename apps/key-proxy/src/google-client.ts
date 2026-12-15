/**
 * google-client.ts — what every Google service of HydraOps signs in with.
 *
 * One OAuth client of the user's own serves them all (its id and secret are kept with the
 * Gmail accounts, gmail.ts), and each service keeps its own accounts and tokens, asked for
 * with its own permissions. Here are the pieces they share: the token endpoint, who signed
 * in, the callback's address, and the JSON plumbing of their control endpoints.
 */
import type { GoogleQuestion } from "./google-mcp.js";

export const authBase = () => (process.env.GOOGLE_AUTH_BASE || "https://accounts.google.com").replace(/\/$/, "");
export const tokenBase = () => (process.env.GOOGLE_TOKEN_BASE || process.env.GOOGLE_API_BASE || "https://oauth2.googleapis.com").replace(/\/$/, "");
const userinfoBase = () => (process.env.GOOGLE_API_BASE || "https://www.googleapis.com").replace(/\/$/, "");
const FETCH_TIMEOUT_MS = 20_000;

export interface GoogleClient { clientId?: string; clientSecret?: string }

/**
 * The services an account is connected to. Google keeps one permission per account and project,
 * whatever the service: revoking a token of one cuts the others off. So a service that forgets
 * an account revokes it only when no other one still uses it.
 */
const services = new Map<string, (accountId: string) => Promise<boolean>>();
export function registerService(name: string, has: (accountId: string) => Promise<boolean>): void { services.set(name, has); }
export async function usedElsewhere(name: string, accountId: string): Promise<string | null> {
  for (const [other, has] of services) if (other !== name && (await has(accountId))) return other;
  return null;
}

export class GoogleError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
  /** With `google_confirmation`: the question Google asks the user, to be shown and answered. Nothing has run. */
  question?: GoogleQuestion;
}

// ─── HTTP helpers ───────────────────────────────────────────────────────────

export async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ ok: boolean; status: number; body: any }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 500) }; }
  return { ok: res.ok, status: res.status, body };
}
export const errorCode = (b: any): string | undefined => (typeof b?.error === "string" ? b.error : typeof b?.error?.status === "string" ? b.error.status.toLowerCase() : typeof b?.error?.code === "number" ? `http_${b.error.code}` : undefined);
export const errorMessage = (b: any, fallback: string): string => (typeof b?.error_description === "string" ? b.error_description : typeof b?.error?.message === "string" ? b.error.message : fallback);

export const REAUTH_CODES = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

/** The token endpoint, with the client's id and secret in the form (Google's way). */
export async function tokenRequest(client: GoogleClient, form: Record<string, string>): Promise<any> {
  if (!client.clientId || !client.clientSecret) throw new GoogleError("app_not_configured", "The Google OAuth client's id and secret are not set.", 400);
  const { ok, status, body } = await fetchJson(`${tokenBase()}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ ...form, client_id: client.clientId, client_secret: client.clientSecret }).toString(),
  });
  if (!ok) throw new GoogleError(errorCode(body) || `http_${status}`, errorMessage(body, `Google's token endpoint answered ${status}.`), status);
  if (typeof body?.access_token !== "string" || typeof body?.expires_in !== "number") {
    throw new GoogleError("invalid_token_response", "Google returned incomplete credentials; connect the account again.");
  }
  return body;
}

/** Who the token belongs to: Google's account id, the address, the name and the picture. */
export async function whoAmI(accessToken: string): Promise<{ id: string; email: string; name: string; avatar?: string }> {
  const { ok, status, body } = await fetchJson(`${userinfoBase()}/oauth2/v3/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!ok || typeof body?.sub !== "string" || typeof body?.email !== "string") {
    throw new GoogleError(errorCode(body) || `http_${status}`, errorMessage(body, `Google did not say which account signed in (${status}).`), status);
  }
  return { id: body.sub, email: body.email.toLowerCase(), name: typeof body.name === "string" && body.name ? body.name : body.email, avatar: typeof body.picture === "string" ? body.picture : undefined };
}

/** A loopback http address, or https: where a Desktop client may send the browser back. */
export function checkRedirectUri(raw: string): string {
  const v = String(raw || "").trim();
  let u: URL;
  try { u = new URL(v); } catch { throw new GoogleError("bad_redirect_uri", "The callback address is not a valid address."); }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (!(u.protocol === "https:" || (u.protocol === "http:" && loopback)) || u.hash || u.username || u.password) {
    throw new GoogleError("bad_redirect_uri", "The callback address must be this computer's loopback (http://127.0.0.1:…) or an https address.");
  }
  return v;
}

export function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
/** The control endpoints take the API's own JSON requests only, never a browser's (see x.ts). */
export function fromApi(req: import("node:http").IncomingMessage): boolean {
  if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) return false;
  if (req.method !== "GET" && !String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) return false;
  return true;
}
/** A control request's JSON, up to 64 KB, or up to `max` where a request may carry a document's text. */
export async function readBody(req: import("node:http").IncomingMessage, max = 64 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) { chunks.push(c as Buffer); if (chunks.reduce((n, b) => n + b.length, 0) > max) throw new GoogleError("body_too_large", "Request too large.", 413); }
  const text = Buffer.concat(chunks).toString("utf-8");
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new GoogleError("bad_json", "The request body is not JSON."); }
}
