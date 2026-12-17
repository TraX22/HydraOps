/**
 * drive.ts — Google Drive (Tools → Google Drive): the user's Drive accounts.
 *
 * The key-proxy holds each account's tokens and runs the operations of its closed table
 * (apps/key-proxy/src/drive.ts). This side keeps the switch and which agents may use each
 * account, relays the sign-in, and is the door the drive_* tools knock on. Reading asks for no
 * approval and costs nothing, but a file may have been written by anyone who shared it: the
 * tools that read are marked as reading outside content, and the task is tainted by them.
 *
 * Writing has a door of its own. A new file asks nobody, since only the user sees it; one put
 * where other people see it, and every change to what is already there (rename, move, a new
 * version, the bin), runs only as the execution of a call the user approved.
 */
import type express from "express";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { askAboutPendingAction, createPendingAction, systemConfigs, tasks } from "@hydraops/db";
import { postLong, storageDir } from "@hydraops/config";
import { driveFormulas, driveReachesOut } from "@hydraops/addons";

const CONFIG_KEY = "drive_config";
/** What an agent may ask for reading; `people` is for the approval card only. */
const AGENT_READS = new Set(["search", "info", "read", "cells", "download"]);
const CHANGES = new Set(["rename", "move", "replace", "trash"]);
const CHANGE_MAX = 50;
const FILE_ID = /^[A-Za-z0-9_-]{5,200}$/;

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
  /** The approved held call a request is the run of, taken so it serves once; null when there is none. */
  claimApprovedCall: (toolName: string, agentId: string, args: unknown) => Promise<{ id: string; args: Record<string, any>; question: any; taskId: string; createdAt: Date } | null>;
  /** Google's questions about one call as the one its card shows, and what the agent is told meanwhile. */
  googleQuestion: { of: (asks: any[], done?: string[], failed?: { id: string; error: string }[]) => unknown; refuses: (choice: string) => boolean; message: string };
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
  if (!r.ok) throw Object.assign(new Error(out?.error?.message || `key-proxy answered ${r.status}`), { status: r.status, code: out?.error?.code, ...(out?.error?.question ? { question: out.error.question } : {}) });
  return out;
}
/** A large file on its way to or from Drive takes up to 20 minutes in the key-proxy. */
const TRANSFER_MS = 21 * 60_000;
/** An operation that may move a large file: it waits for as long as that takes, and `signal` stops it. */
async function longCall(body: unknown, signal: AbortSignal): Promise<any> {
  const base = (process.env.KEY_PROXY_URL || "http://127.0.0.1:9099").replace(/\/$/, "");
  const { ok, status, data } = await postLong(`${base}/drive/call`, body, { timeoutMs: TRANSFER_MS, signal });
  if (!ok) throw Object.assign(new Error(data?.error?.message || `key-proxy answered ${status}`), { status, code: data?.error?.code, ...(data?.error?.question ? { question: data.error.question } : {}) });
  return data;
}
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;
function failure(res: express.Response, e: any): void {
  res.status(e?.status ?? 503).json({ error: e?.code || "drive_failed", message: e?.message || "The request to Google failed." });
}
/** Where Google sends the browser back: this HydraOps, on the machine the browser runs on (see Gmail's). */
const redirectUri = () => `http://127.0.0.1:${Number(process.env.PORT ?? 3000)}/api/integrations/drive/callback`;

/** The ids a change names, each once; null when they are not ids or are too many. */
function idsOf(args: any): string[] | null {
  const ids = [...new Set((Array.isArray(args?.ids) ? args.ids : []).map((x: unknown) => String(x ?? "").trim()))] as string[];
  return ids.length >= 1 && ids.length <= CHANGE_MAX && ids.every((id) => FILE_ID.test(id)) ? ids : null;
}

/** The tools that write, each with a door only through /drive/write. */
const WRITERS = new Set(["drive_create", "drive_append", "drive_change", "drive_edit"]);
/** What drive_append and drive_edit say of the inside of a file. */
const inside = (a: any) => ({ tab: a.tab, rows: a.rows, text: a.text, range: a.range, values: a.values, formulas: a.formulas === true, find: a.find, replace: a.replace });
/** The largest file that goes to Google inside a request (the key-proxy's own limit); larger ones need gwscli. */
const REQUEST_MAX_BYTES = 7 * 1024 * 1024;
/** How much of what a cell has now is sent to the card. What it will have is never cut: it is what the user approves. */
const BEFORE_MAX = 500;
/** What keeps an edit from being possible, told on the card before the user approves it. */
const EDIT_PROBLEMS = new Set(["bad_range", "bad_rows", "bad_find", "no_tab", "not_editable", "other_kind", "in_the_bin", "text_not_found", "too_large", "edit_refused"]);

/** The last moment a file may have changed to be the one a held call was about (the row keeps whole seconds, and Windows may date a file a few milliseconds ahead of the clock). */
const heldUntil = (createdAt: Date): number => createdAt.getTime() + 1050;

/** What the card of a held call shows. `problem`: why approving it could only fail. */
export interface DrivePreview {
  account?: string; problem?: string;
  files?: { id: string; name: string; type: string; folder: boolean; link?: string; others?: string[] | null; missing?: boolean }[];
  /** Where it goes: the folder, and who else sees what is in it (null: Google does not say). */
  folder?: { name: string; others: string[] | null };
  /** The file of HydraOps that is uploaded. */
  source?: { name: string; size: number; path: string };
  /** drive_edit on a sheet: every cell it writes, whole, with what each has now (`beforeLength`: that was cut, and this is how long it is). */
  cells?: { tab: string; list: { cell: string; before: string; beforeLength?: number; after: string; wasFormula?: boolean }[] };
  /** drive_edit on a document: how many times the text is there, and the first ones with what is around them. */
  matches?: { count: number; samples: { before: string; after: string }[] };
  /** The images, HTML or formulas of a new file that could make Google visit an address. */
  reaches?: string[];
  /** Google could not be asked: the account, the folder and who sees it are missing here. */
  unread?: boolean;
}

export function mountDrive(api: express.Router, { db, sameSiteOnly, callbackParams, saveGoogleClient, callbackPage, claimApprovedCall, googleQuestion }: DriveDeps): { preview: (row: any) => Promise<DrivePreview> } {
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
  /**
   * What stops a transfer: whoever asked for it is gone, or the user stopped the task. The tool
   * that waits does not hear of the second, so the task is looked at while it lasts.
   */
  async function stoppable<T>(res: express.Response, taskId: string | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const gone = () => { if (!res.writableFinished) stop.abort(new Error("Nobody waits for this transfer any more.")); };
    res.once("close", gone);
    const look = taskId ? setInterval(() => {
      void db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, taskId)).limit(1)
        .then(([t]: any[]) => { if (t?.status === "cancelled") stop.abort(new Error("The user stopped the task.")); }, () => {});
    }, 2_000) : undefined;
    try { return await run(stop.signal); }
    catch (e) { throw stop.signal.aborted ? Object.assign(stop.signal.reason as Error, { status: 409, code: "stopped" }) : e; }
    finally { clearInterval(look); res.off("close", gone); }
  }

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
  // Google's gwscli, for files too large for a request: installed, checked for a newer one, removed.
  api.post(`${BASE}/gwscli`, guarded(async (req, res) => {
    const action = String(req.body?.action ?? "");
    const { data, ok, status: code } = await postLong(`${(process.env.KEY_PROXY_URL || "http://127.0.0.1:9099").replace(/\/$/, "")}/drive/gwscli`, { action }, { timeoutMs: 7 * 60_000 });
    if (!ok) throw Object.assign(new Error(data?.error?.message || `key-proxy answered ${code}`), { status: code, code: data?.error?.code });
    res.json({ ...(await status()), ...(action === "check" ? { gwscliUpdate: data.update === true } : {}) });
  }));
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

  // ── The drive_* tools' doors ──
  /** The account a call is for, among those this agent may use; a refusal is thrown as its answer. */
  async function accountFor(agentId: string, name: unknown): Promise<any> {
    const refuse = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code });
    const wanted = String(name ?? "").trim().toLowerCase();
    const st = await status();
    if (!st.enabled) throw refuse(403, "drive_disabled", "Google Drive is switched off in Tools → Google Drive.");
    const allowed = (st.accounts as any[]).filter((a) => agentId && a.agents.includes(agentId));
    const names = allowed.map((a) => a.email).join(", ");
    if (!allowed.length) throw refuse(403, "no_account", `No Google Drive account is enabled for ${agentId || "this agent"}. The user assigns accounts to agents in Tools → Google Drive.`);
    if (!wanted && allowed.length > 1) throw refuse(400, "which_account", `This agent may use several Drive accounts: ${names}. Pass \`account\`; if the request does not say which, ask the user.`);
    const account = wanted ? allowed.find((a) => String(a.email).toLowerCase() === wanted || a.id === wanted) : allowed[0];
    if (!account) throw refuse(403, "account_not_allowed", `The account "${wanted.slice(0, 100)}" is not one this agent may use in Drive. It may use: ${names}.`);
    return account;
  }
  api.post("/drive/read", guarded(async (req, res) => {
    const agentId = String(req.body?.agentId ?? "").trim().toLowerCase();
    const op = String(req.body?.op ?? "");
    if (!AGENT_READS.has(op)) return res.status(400).json({ error: "unknown_op", message: `"${op.slice(0, 40)}" is not one of the ways to read Drive.` });
    const account = await accountFor(agentId, req.body?.account);
    const params = req.body?.params && typeof req.body.params === "object" ? req.body.params : {};
    const taskId = typeof req.body?.taskId === "string" && TASK_ID.test(req.body.taskId) ? req.body.taskId : undefined;
    // Where a large file is left is said here, never by the caller: the folder of its own task.
    const out = op === "download"
      ? await stoppable(res, taskId, (signal) => longCall({ accountId: account.id, op, params: { ...params, into: taskId ? `results/${taskId}` : undefined } }, signal))
      : await proxy("POST", "/call", { accountId: account.id, op, params }, 220_000);
    console.log(`[api] drive: ${agentId} did ${op} as ${account.email}`);
    res.json({ ok: true, op, account: { id: account.id, email: account.email, level: account.level }, body: out?.body ?? {} });
  }));

  /**
   * The file a call names, as a path inside the storage folder: one of its own task, one
   * attached by the user, or ("results/<task>/<name>") one that an earlier task of the same
   * conversation left. Null when it is none of those.
   */
  async function sourceOf(ref: unknown, taskId: string | undefined): Promise<{ path: string; name: string; size: number; changedAt: number } | null> {
    const rel = String(ref ?? "").trim().replace(/\\/g, "/").replace(/^\/?storage\//, "");
    const parts = rel.split("/");
    const name = parts[parts.length - 1];
    if (!name || parts.some((p) => !p || p === "." || p === "..")) return null;
    const places: string[] = [];
    if (parts.length === 1) { if (taskId) places.push(`results/${taskId}/${name}`); places.push(`uploads/${name}`); }
    else if (parts.length === 2 && parts[0] === "uploads") places.push(rel);
    else if (parts.length === 3 && parts[0] === "results" && taskId) {
      const channelOf = async (id: string) => (await db.select({ channel: tasks.channel }).from(tasks).where(eq(tasks.id, id)).limit(1))[0]?.channel;
      const own = parts[1] === taskId;
      if (own || ((await channelOf(taskId)) !== undefined && (await channelOf(parts[1])) === (await channelOf(taskId)))) places.push(rel);
    }
    for (const place of places) {
      const base = path.resolve(storageDir, place.startsWith("uploads/") ? "uploads" : "results");
      const full = path.resolve(storageDir, place);
      if (!full.startsWith(base + path.sep)) continue;
      // Again on the real path: a link inside the folder may lead out of it.
      const real = await realpath(full).catch(() => ""), root = await realpath(base).catch(() => "");
      const st = real && root && real.startsWith(root + path.sep) ? await stat(real).catch(() => null) : null;
      if (st?.isFile()) return { path: place, name: name.replace(/^\d{13}-/, ""), size: st.size, changedAt: Math.max(st.mtimeMs, st.ctimeMs) };
    }
    return null;
  }

  api.post("/drive/write", guarded(async (req, res) => {
    const agentId = String(req.body?.agentId ?? "").trim().toLowerCase();
    const taskId = typeof req.body?.taskId === "string" && TASK_ID.test(req.body.taskId) ? req.body.taskId : undefined;
    const toolName = String(req.body?.toolName ?? "");
    const asked = req.body?.args && typeof req.body.args === "object" ? req.body.args : {};
    if (!WRITERS.has(toolName)) return res.status(400).json({ error: "bad_tool", message: "Not a tool that writes to Drive." });
    // What changes something, or is put where others see it, runs from the arguments the user
    // approved. A new file of the user's own needs none; it has a call to claim only when it
    // comes back with the answer to a question of Google's.
    const claim = await claimApprovedCall(toolName, agentId, asked);
    if (!claim && (toolName === "drive_change" || toolName === "drive_edit" || asked.shared === true)) {
      console.warn(`[api] drive: a ${toolName} call for ${agentId || "?"} matched no approved call: refused`);
      return res.status(403).json({ error: "not_approved", message: "This is not done in Drive without the user's approval of that exact call, and there is no approved call matching this one." });
    }
    const args: Record<string, any> = claim?.args ?? asked;
    const question = claim?.question?.answer ? claim.question : null;
    const account = await accountFor(agentId, args.account);
    const who = { id: account.id, email: account.email, level: account.level };
    const op = toolName === "drive_create" ? "create" : toolName === "drive_append" ? "append" : toolName === "drive_edit" ? (args.find !== undefined ? "replace_text" : "set_cells") : String(args.action ?? "");
    if (toolName === "drive_change" && !CHANGES.has(op)) return res.status(400).json({ error: "bad_action", message: `"${op.slice(0, 40)}" is not an action of drive_change.` });

    let source: string | undefined;
    if (String(args.file ?? "").trim() && (op === "create" || op === "replace")) {
      // An approved call takes the file of the task that asked, as it was then: not another of
      // the same name, nor one written over it while the user was deciding.
      const found = await sourceOf(args.file, claim?.taskId ?? taskId);
      if (!found) return res.status(404).json({ error: "no_such_file", message: `"${String(args.file).slice(0, 120)}" is not a file of this task or one attached to this conversation. Give its name as the task has it.` });
      source = found.path;
    }
    const ids = op === "create" ? [""] : idsOf(toolName === "drive_change" ? args : { ids: [args.id] });
    if (!ids || (ids.length > 1 && (op === "rename" || op === "replace"))) return res.status(400).json({ error: "bad_ids", message: op === "rename" || op === "replace" ? `drive_change ${op} takes one file id in \`ids\`.` : `Give 1 to ${CHANGE_MAX} file ids in \`ids\`.` });

    const states = new Map<string, string>((question?.items ?? []).map((i: any) => [String(i.id ?? ""), i.state]));
    const done: string[] = [...(question?.done ?? [])];
    const failed: { id: string; error: string }[] = [...(question?.failed ?? [])];
    const asks: any[] = [];
    let body: any = {};
    const left = question ? ids.filter((id) => states.has(id)) : ids;
    for (const id of left) {
      if (question && googleQuestion.refuses(question.answer.value)) { failed.push({ id, error: "the user did not allow it when Google asked" }); continue; }
      try {
        const request = {
          accountId: account.id, op,
          params: { ...(id ? { id } : {}), kind: args.kind, name: args.name, text: args.text, folder: args.folder, source, ...(claim && source ? { unchangedSince: heldUntil(claim.createdAt) } : {}), shared: !!claim && args.shared === true,
            ...(toolName === "drive_append" || toolName === "drive_edit" ? inside(args) : {}) },
          ...(question ? { answer: { state: states.get(id), choice: question.answer.value } } : {}),
        };
        const out = source ? await stoppable(res, taskId, (signal) => longCall(request, signal)) : await proxy("POST", "/call", request, 400_000);
        body = out?.body ?? {};
        done.push(id);
      } catch (e: any) {
        // Nothing ran for this one: Google asks the user first. Asked together, once the rest is done.
        if (e?.code === "google_confirmation" && e.question) { asks.push({ ...(id ? { id } : {}), question: e.question }); continue; }
        // One thing only, or the account itself is the problem: the refusal is the answer.
        if (ids.length === 1 || ["read_only", "mcp_refused", "drive_reauth_required", "no_such_account", "not_a_folder", "in_the_bin", "root_out_of_reach"].includes(e?.code)) throw e;
        failed.push({ id, error: e?.code === "not_found" ? "no such file" : String(e?.message ?? e).slice(0, 200) });
        if (["rate_limited", "mcp_unreachable"].includes(e?.code)) { for (const rest of left.slice(left.indexOf(id) + 1)) failed.push({ id: rest, error: "not tried" }); break; }
      }
    }
    if (asks.length) {
      const q = googleQuestion.of(asks, done, failed);
      // A call that needed no approval has no card yet: it gets one, for the question.
      const [task] = claim || !taskId ? [] : await db.select({ channel: tasks.channel }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
      const waits = claim ? await askAboutPendingAction(db, claim.id, q) : !!task && !!(await createPendingAction(db, { taskId: taskId!, agentId, channel: task.channel, toolName, args, origins: [], question: q }));
      if (waits) {
        console.log(`[api] drive: Google asks the user about ${asks.length}/${ids.length} of a ${op} of ${agentId} as ${account.email}; the call waits for the answer`);
        return res.status(202).json({ waiting: true, message: googleQuestion.message });
      }
      for (const a of asks) failed.push({ id: a.id ?? "", error: "Google asks the user to confirm it, and the question could not be shown" });
    }
    console.log(`[api] drive: ${agentId} ${op} ${done.length}/${ids.length} as ${account.email}`);
    res.json({ ok: true, op, account: who, done: op === "create" ? [] : done, failed, ...body, ...(question ? { googleAsked: question.title, googleAnswer: question.answer.label } : {}) });
  }));

  /** What a held drive_create or drive_change is about, read from the STORED call: names in place of ids, and who else sees them. */
  async function preview(row: any): Promise<DrivePreview> {
    const args = row.args && typeof row.args === "object" ? row.args : {};
    const reaches = row.toolName === "drive_create" ? driveReachesOut(args) : driveFormulas(args);
    // What the text reaches needs no answer from Google, so it is told without one too.
    const about = await describe(row, args).catch((e: any): DrivePreview => { if (!reaches.length) throw e; return { unread: true }; });
    return { ...about, ...(reaches.length ? { reaches } : {}) };
  }
  async function describe(row: any, args: any): Promise<DrivePreview> {
    let account: any;
    try { account = await accountFor(String(row.agentId ?? "").toLowerCase(), args.account); }
    catch (e: any) { return { problem: e?.message || "The account cannot be used." }; }
    const out: DrivePreview = { account: account.email };
    if (account.level === "read") return { ...out, problem: `${account.email} is connected to read only.` };
    const read = async (op: string, id: string) => (await proxy("POST", "/call", { accountId: account.id, op, params: { id } }, 70_000))?.body ?? {};
    const others = async (id: string): Promise<string[] | null> => (await read("people", id).catch(() => ({}))).others ?? null;
    const creates = row.toolName === "drive_create", edits = row.toolName === "drive_edit" || row.toolName === "drive_append";
    if (!creates) {
      const ids = idsOf(edits ? { ids: [args.id] } : args);
      if (!ids) return { ...out, problem: "The call names no file." };
      const one = async (id: string) => {
        try {
          const f = (await read("info", id)).file;
          return { id, name: String(f.name), type: String(f.type), folder: !!f.folder, ...(f.link ? { link: f.link } : {}), ...(f.trashed && args.action !== "trash" ? { missing: true } : {}), others: await others(id) };
        } catch (e: any) { if (e?.code !== "not_found" && e?.code !== "bad_id") throw e; return { id, name: "", type: "", folder: false, missing: true }; }
      };
      out.files = [];
      for (let i = 0; i < ids.length; i += 5) out.files.push(...(await Promise.all(ids.slice(i, i + 5).map(one))));
      if (out.files.every((f) => f.missing)) out.problem = ids.length === 1 ? "That file is no longer in Drive." : "None of those files is in Drive any more.";
    }
    if (row.toolName === "drive_edit" && !out.problem) {
      // What it would change, as it is now; what Google or the file says against it is why approving would fail.
      const op = args.find !== undefined ? "matches" : "cells";
      try {
        const now = (await proxy("POST", "/call", { accountId: account.id, op, params: { id: args.id, ...inside(args) } }, 200_000))?.body ?? {};
        if (op === "matches") out.matches = { count: Number(now.count) || 0, samples: now.samples ?? [] };
        else out.cells = { tab: String(now.tab ?? ""), list: (now.changes ?? []).map((c: any) => { const before = String(c.before); return { ...c, before: before.slice(0, BEFORE_MAX), ...(before.length > BEFORE_MAX ? { beforeLength: before.length } : {}) }; }) };
      } catch (e: any) { if (!EDIT_PROBLEMS.has(e?.code)) throw e; out.problem = e.message; }
    }
    if ((creates || args.action === "move") && String(args.folder ?? "").trim()) {
      const id = String(args.folder).trim();
      if (id === "root") {
        out.folder = { name: "My Drive", others: [] };
        if (args.action === "move" && account.level === "own") out.problem = "An account that reaches only HydraOps' files cannot move one to the top of My Drive.";
      }
      else {
        try {
          const f = (await read("info", id)).file;
          if (!f.folder) out.problem = `"${f.name}" is not a folder.`;
          else out.folder = { name: String(f.name), others: await others(id) };
        } catch (e: any) { if (e?.code !== "not_found" && e?.code !== "bad_id") throw e; out.problem = "The folder is not in Drive."; }
      }
    }
    if (String(args.file ?? "").trim()) {
      const src = await sourceOf(args.file, String(row.taskId ?? ""));
      if (src && src.changedAt > heldUntil(new Date(row.createdAt))) out.problem = `The file "${src.name}" changed after the agent proposed this. Reject it and ask the agent to propose it again.`;
      // Too large for a request: without gwscli, or over its limit, approving it could only fail.
      if (src && src.size > REQUEST_MAX_BYTES && !out.problem) {
        const gws = (await proxy("GET", "/status")).gwscli;
        if (src.size > Number(gws?.maxBytes)) out.problem = `The file "${src.name}" is over ${Math.round(Number(gws?.maxBytes) / 1024 / 1024)} MB, the largest HydraOps uploads to Drive.`;
        else if (!gws?.installed) out.problem = `The file "${src.name}" is ${Math.ceil(src.size / 1024 / 1024)} MB. Files over ${REQUEST_MAX_BYTES / 1024 / 1024} MB need Google's gwscli: install it in Tools → Google Drive → Large files, then approve this.`;
      }
      if (src) out.source = { name: src.name, size: src.size, path: src.path }; else out.problem = `The file "${String(args.file).slice(0, 120)}" is not in HydraOps.`;
    }
    return out;
  }
  return { preview };
}
