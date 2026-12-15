/**
 * drive.ts — Google Drive (Tools → Google Drive): the user's Drive accounts.
 *
 * The key-proxy holds each account's tokens and runs the operations of its closed table
 * (apps/key-proxy/src/drive.ts). This side keeps the switch and which agents may use each
 * account, relays the sign-in, and is the door the drive_* tools knock on. Reading asks for no
 * approval and costs nothing, but a file may have been written by anyone who shared it: the
 * tools that read are marked as reading outside content, and the task is tainted by them.
 */
import type express from "express";
import { eq } from "drizzle-orm";
import { systemConfigs } from "@hydraops/db";

const CONFIG_KEY = "drive_config";
interface DriveConfig { enabled: boolean; accounts: Record<string, { agents: string[] }> }

export interface DriveDeps {
  db: any;
  /** Refuses (and answers) a request that did not come from HydraOps itself. */
  sameSiteOnly: (req: express.Request, res: express.Response) => boolean;
  /** The code and state in the address a sign-in landed on, or null. */
  callbackParams: (url: string) => { code: string; state: string } | null;
  /** Stores the Google OAuth client, the one Gmail and Drive share. */
  saveGoogleClient: (clientId: string, clientSecret: string) => Promise<unknown>;
  /** The page the browser is left on after a sign-in, with its headers. */
  callbackPage: (req: express.Request, res: express.Response, finish: (params: { code: string; state: string }) => Promise<any>) => Promise<void>;
}

const ACCOUNT_ID = /^[0-9]{1,30}$/;
const AGENT_ID = /^[a-z0-9_-]{1,64}$/;

async function proxy(method: "GET" | "POST", p: string, body?: unknown, timeoutMs = 30_000): Promise<any> {
  const base = (process.env.KEY_PROXY_URL || "http://127.0.0.1:9099").replace(/\/$/, "");
  const r = await fetch(`${base}/drive${p}`, {
    method,
    headers: method === "POST" ? { "content-type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const out: any = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(out?.error?.message || `key-proxy answered ${r.status}`), { status: r.status, code: out?.error?.code });
  return out;
}
function failure(res: express.Response, e: any): void {
  res.status(e?.status ?? 503).json({ error: e?.code || "drive_failed", message: e?.message || "The request to Google failed." });
}
/** Where Google sends the browser back: this HydraOps, on the machine the browser runs on (see Gmail's). */
const redirectUri = () => `http://127.0.0.1:${Number(process.env.PORT ?? 3000)}/api/integrations/drive/callback`;

export function mountDrive(api: express.Router, { db, sameSiteOnly, callbackParams, saveGoogleClient, callbackPage }: DriveDeps): void {
  async function readConfig(): Promise<DriveConfig> {
    const [row] = await db.select().from(systemConfigs).where(eq(systemConfigs.key, CONFIG_KEY)).limit(1);
    const cfg: DriveConfig = { enabled: true, accounts: {} };
    if (!row) return cfg;
    try {
      const saved = JSON.parse(row.value);
      if (typeof saved?.enabled === "boolean") cfg.enabled = saved.enabled;
      for (const [id, v] of Object.entries<any>(saved?.accounts ?? {})) {
        if (ACCOUNT_ID.test(id) && Array.isArray(v?.agents)) cfg.accounts[id] = { agents: v.agents.filter((a: unknown) => typeof a === "string") };
      }
    } catch (e: any) {
      console.warn(`[api] drive: the saved Drive settings could not be read (${e?.message ?? e}); using the defaults`);
    }
    return cfg;
  }
  async function writeConfig(cfg: DriveConfig): Promise<void> {
    const value = JSON.stringify(cfg);
    await db.insert(systemConfigs).values({ key: CONFIG_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: systemConfigs.key, set: { value, updatedAt: new Date() } }).run();
  }
  /** What the card shows: the key-proxy's view of the accounts plus this side's settings. */
  async function status(): Promise<any> {
    const [st, cfg] = await Promise.all([proxy("GET", "/status"), readConfig()]);
    return { ...st, enabled: cfg.enabled, redirectUri: redirectUri(), accounts: (st.accounts ?? []).map((a: any) => ({ ...a, agents: cfg.accounts[a.id]?.agents ?? [] })) };
  }
  const guarded = (run: (req: express.Request, res: express.Response) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
    if (!sameSiteOnly(req, res)) return;
    try { await run(req, res); } catch (e: any) { failure(res, e); }
  };
  const BASE = "/system/integrations/drive";

  api.get(BASE, async (_req, res) => { try { res.json(await status()); } catch (e: any) { failure(res, e); } });

  // Settings kept here: the switch and the agents allowed per account.
  api.post(BASE, guarded(async (req, res) => {
    const cfg = await readConfig();
    if (typeof req.body?.enabled === "boolean") cfg.enabled = req.body.enabled;
    for (const a of Array.isArray(req.body?.accounts) ? req.body.accounts : []) {
      if (typeof a?.id !== "string" || !ACCOUNT_ID.test(a.id) || !Array.isArray(a.agents)) continue;
      cfg.accounts[a.id] = { agents: [...new Set<string>(a.agents.map((x: unknown) => String(x).trim().toLowerCase()).filter((x: string) => AGENT_ID.test(x)))] };
    }
    await writeConfig(cfg);
    res.json(await status());
  }));

  // The Google client's id and secret: straight to the key-proxy, never stored or logged here.
  api.post(`${BASE}/app`, guarded(async (req, res) => {
    await saveGoogleClient(String(req.body?.clientId ?? ""), String(req.body?.clientSecret ?? ""));
    res.json(await status());
  }));

  // Connecting one more account, or one already connected (`id`) at another level.
  api.post(`${BASE}/connect`, guarded(async (req, res) => {
    const out = await proxy("POST", "/connect", { level: String(req.body?.level ?? ""), id: typeof req.body?.id === "string" ? req.body.id : undefined, redirectUri: redirectUri() });
    console.log(`[api] drive: account sign-in requested; open this link in a browser, signed in to Google as the account to connect:\n[api]   ${out.url}`);
    res.json(out);
  }));
  api.post(`${BASE}/cancel`, guarded(async (_req, res) => { await proxy("POST", "/cancel"); res.json(await status()); }));
  // Asks Google's server again, after the user changed something in Google Cloud.
  api.post(`${BASE}/check`, guarded(async (req, res) => { await proxy("POST", "/check", { id: String(req.body?.id ?? "") }, 60_000); res.json(await status()); }));
  api.post(`${BASE}/disconnect`, guarded(async (req, res) => {
    const id = String(req.body?.id ?? "");
    await proxy("POST", "/disconnect", { id });
    const cfg = await readConfig();
    if (ACCOUNT_ID.test(id)) delete cfg.accounts[id];
    await writeConfig(cfg);
    res.json(await status());
  }));
  // The address Google sent the browser to, pasted by hand (server mode).
  api.post(`${BASE}/finish`, guarded(async (req, res) => {
    const params = callbackParams(String(req.body?.url ?? ""));
    if (!params) return res.status(400).json({ error: "bad_callback_url", message: "That address has no code and state from Google. Paste the whole address the browser landed on." });
    const out = await proxy("POST", "/finish", params, 60_000);
    res.json({ ...(await status()), connected: out.account });
  }));
  // The automatic road: Google sends the browser straight here (loopback, this computer's HydraOps).
  api.get("/integrations/drive/callback", (req, res) => callbackPage(req, res, (params) => proxy("POST", "/finish", params, 60_000)));

  // ── The drive_* tools' door ──
  api.post("/drive/read", guarded(async (req, res) => {
    const agentId = String(req.body?.agentId ?? "").trim().toLowerCase();
    const wanted = String(req.body?.account ?? "").trim().toLowerCase();
    const op = String(req.body?.op ?? "");
    const st = await status();
    if (!st.enabled) return res.status(403).json({ error: "drive_disabled", message: "Google Drive is switched off in Tools → Google Drive." });
    const allowed = (st.accounts as any[]).filter((a) => agentId && a.agents.includes(agentId));
    const names = allowed.map((a) => a.email).join(", ");
    if (!allowed.length) return res.status(403).json({ error: "no_account", message: `No Google Drive account is enabled for ${agentId || "this agent"}. The user assigns accounts to agents in Tools → Google Drive.` });
    if (!wanted && allowed.length > 1) return res.status(400).json({ error: "which_account", message: `This agent may use several Drive accounts: ${names}. Pass \`account\`; if the request does not say which, ask the user.` });
    const account = wanted ? allowed.find((a) => String(a.email).toLowerCase() === wanted || a.id === wanted) : allowed[0];
    if (!account) return res.status(403).json({ error: "account_not_allowed", message: `The account "${wanted.slice(0, 100)}" is not one this agent may use in Drive. It may use: ${names}.` });
    const params = req.body?.params && typeof req.body.params === "object" ? req.body.params : {};
    const out = await proxy("POST", "/call", { accountId: account.id, op, params }, 220_000);
    console.log(`[api] drive: ${agentId} did ${op} as ${account.email}`);
    res.json({ ok: true, op, account: { id: account.id, email: account.email, level: account.level }, body: out?.body ?? {} });
  }));
}
