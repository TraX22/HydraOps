// Held actions over Telegram (prompt-injection defense, see @hydraops/addons provenance.ts).
//
// When an agent that read outside content wants to act, the call is held for the user.
// While the user is away from the app, this sends each new held call to every
// allowlisted chat with ✅ Approve / ❌ Reject buttons, and turns a button press into the
// same API call the chat card makes. The API does the deciding (expiry, already
// decided, publishing action.approved); the bot only relays.

import { pendingActions, tasks, projectChannelsQuietOnTelegram } from "@hydraops/db";
import { and, eq, inArray, isNull } from "drizzle-orm";

export interface HeldActionsDeps {
  db: any;
  apiUrl: string;
  apiHeaders: (extra?: Record<string, string>) => Record<string, string>;
  getConfig: () => Promise<{ enabled: boolean; allowlist: number[]; notifications?: { heldActions?: boolean } }>;
  getToken: () => Promise<string>;
  tg: (token: string, method: string, params: Record<string, unknown>) => Promise<any>;
}

const POLL_MS = 15_000;
// a: approve this call · t: approve it for the rest of the task · r: reject
const CALLBACK = /^held:(a|t|r|q\d{1,2}):([0-9a-f-]{36})$/i;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/**
 * Messages sent for each still-undecided action, so that when it is decided somewhere
 * else (the app, or another paired chat) the buttons can be taken off. In memory: after
 * a bot restart an old message keeps its buttons, and pressing one only answers
 * "Already decided".
 */
const sentNotices = new Map<string, { chatId: number; messageId: number; text: string }[]>();
const MAX_TRACKED = 200;

/**
 * Tasks whose held calls were decided from here: once every call is decided the worker
 * starts a continuation task (see @hydraops/db createContinuationTask) and the agent's
 * follow-up reply lands in the app; this delivers it to the chats that saw the notice.
 * Dropped after CONTINUATION_WAIT_MS if no continuation shows up.
 */
const awaitingContinuation = new Map<string, { chats: Set<number>; agent: string; since: number }>();
const CONTINUATION_WAIT_MS = 30 * 60_000;

/** The line added under a notice once its action was decided. */
function outcomeLine(status: string, result: unknown): string {
  const detail = typeof result === "string" && result ? `\n${clip(result.replace(/\s+/g, " "), 200)}` : "";
  switch (status) {
    case "approved": return "✅ Approved — the agent's worker is running it.";
    case "executed": return `✅ Approved and done.${detail}`;
    case "failed": return `⚠️ Approved, but it failed.${detail}`;
    case "rejected": return "❌ Rejected — it will not run.";
    case "expired": return "⌛ Expired — it will not run.";
    default: return `Decided (${status}).`;
  }
}

/** X's length rule: 280 weighted characters, every URL counting as 23. */
const xLength = (text: string) => text.replace(/https?:\/\/\S+/gi, "x".repeat(23)).length;

/** A calendar_add that carries a finished x_post call: a post scheduled for later. */
const isScheduledPost = (a: any): boolean => a?.toolName === "calendar_add" && a.args?.call?.tool === "x_post" && !!a.args.call.args && typeof a.args.call.args === "object";

/** A post for X, shown as it will be published: the account, every part with its length and images, the cost. */
function describePost(a: any): string {
  // Scheduled through the calendar, the entry carries the same call with the date it goes out.
  const scheduled = isScheduledPost(a);
  const args = (scheduled ? a.args.call.args : a.args) ?? {};
  const when = scheduled ? `${a.args.date ?? ""} ${a.args.time ?? ""}${a.args.timezone ? ` (${a.args.timezone})` : ""}`.trim() : "";
  const parts: any[] = Array.isArray(args.parts) ? args.parts : [];
  const lines = parts.map((p, i) => {
    const text = String(p?.text ?? "");
    const n = xLength(text);
    const media: string[] = Array.isArray(p?.media) ? p.media.map(String) : [];
    return [
      `${parts.length > 1 ? `${i + 1}/ ` : ""}${clip(text, 1000)}`,
      `(${n}/280${n > 280 ? " — over the limit for a non-Premium account" : ""}${media.length ? `, ${media.map((m) => /\.mp4$/i.test(m) ? `video ${m}` : m).join(", ")}` : ""})`,
    ].join("\n");
  });
  const usd = parts.reduce((t, p) => t + (/https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(String(p?.text ?? "")) ? 0.2 : 0.015), 0);
  // What goes with the first part: a reply, a quote, a poll, who may reply.
  const extras = [
    args.reply_to ? `A reply to post ${args.reply_to}.` : "",
    args.quote ? `Quotes post ${args.quote}.` : "",
    args.poll && Array.isArray(args.poll.options) ? `Poll: ${args.poll.options.map(String).join(" · ")} (runs ${(Number(args.poll.duration_minutes || 0) / 60).toFixed(1)} h).` : "",
    args.reply_settings && args.reply_settings !== "everyone" ? `Only ${String(args.reply_settings)} may reply.` : "",
  ].filter(Boolean).join(" ");
  return [
    `⏸ ${scheduled ? "Schedule a post on X" : "Publish on X"} — ${a.agentId} wants to post as @${String(args.account ?? "").replace(/^@/, "")}${parts.length > 1 ? ` (a thread of ${parts.length} parts)` : ""}${scheduled ? ` on ${when}` : ""}`,
    ...lines,
    extras,
    scheduled
      ? `Approved now, it goes into the calendar and is published at that time as shown, without asking again. About ${usd.toFixed(3)} USD, charged by X to your developer account then. Expires in 24 h.`
      : `About ${usd.toFixed(3)} USD, charged by X to your developer account. Expires in 24 h.`,
  ].filter(Boolean).join("\n\n");
}

const X_ACT_WORDS: Record<string, string> = { create: "create the list", update: "change the list", add_member: "add to a list", remove_member: "remove from a list", pin: "pin the list", unpin: "unpin the list", like: "like post", unlike: "unlike post", repost: "repost", unrepost: "undo the repost of", bookmark: "bookmark post", unbookmark: "remove from bookmarks post", delete: "delete its own post", hide_reply: "hide reply", unhide_reply: "show again reply", follow: "follow", unfollow: "unfollow", block: "block", unblock: "unblock", mute: "mute", unmute: "unmute" };
const X_ACT_USD: Record<string, number> = { create: 0.01, update: 0.005, add_member: 0.005, remove_member: 0.005, pin: 0.005, unpin: 0.005, like: 0.015, repost: 0.015, follow: 0.015, block: 0.015, mute: 0.015, unlike: 0.01, unrepost: 0.01, unfollow: 0.01, unblock: 0.01, bookmark: 0.005, unbookmark: 0.005, delete: 0.005, hide_reply: 0.005, unhide_reply: 0.005, unmute: 0.005 };
/** An action on X (x_engage, x_users): what, to whom, as which account, and X's price. */
function describeXAct(a: any): string {
  const args = a.args ?? {};
  const action = String(args.action ?? "");
  // The same order the API uses to pick the target: the conversation, then the id, then the handle.
  let target = args.conversation ? `conversation ${args.conversation}` : args.id ? String(args.id) : args.username ? `@${String(args.username).replace(/^@/, "")}` : "";
  if (a.toolName === "x_lists") target = action === "create" ? `"${args.name ?? ""}"${args.private === true ? " (private)" : ""}` : ["add_member", "remove_member"].includes(action) ? `${target} ${action === "add_member" ? "to" : "from"} list ${args.list ?? "?"}` : `${args.list ?? "?"}${args.name ? ` ("${args.name}")` : ""}`;
  if (a.toolName === "x_dm") {
    return [
      `⏸ Direct message on X — ${a.agentId} wants to send to ${target} as @${String(args.account ?? "").replace(/^@/, "")}`,
      clip(String(args.text ?? ""), 1000),
      "About 0.015 USD, charged by X to your developer account. Expires in 24 h.",
    ].join("\n\n");
  }
  return [
    `⏸ Act on X — ${a.agentId} wants to ${X_ACT_WORDS[action] ?? action} ${target} as @${String(args.account ?? "").replace(/^@/, "")}`,
    `About ${(X_ACT_USD[action] ?? 0.015).toFixed(3)} USD, charged by X to your developer account. Expires in 24 h.`,
  ].join("\n\n");
}

/** An e-mail to send from Gmail: the account, who gets it, the subject, the text, the files. */
function describeGmailSend(a: any): string {
  const args = a.args ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : typeof v === "string" ? v : "");
  const head = [
    `To: ${list(args.to) || "(the sender of the message answered)"}`,
    list(args.cc) ? `Cc: ${list(args.cc)}` : "",
    list(args.bcc) ? `Bcc: ${list(args.bcc)}` : "",
    `Subject: ${String(args.subject ?? "").trim() || (args.reply_to || args.forward ? "(from the original message)" : "(no subject)")}`,
    args.reply_to ? `A reply to message ${args.reply_to}.` : "",
    args.forward ? `Forwards message ${args.forward}.` : "",
    Array.isArray(args.attachments) && args.attachments.length ? `Attachments: ${args.attachments.map(String).join(", ")}` : "",
  ].filter(Boolean).join("\n");
  return [`⏸ Send from Gmail — ${a.agentId} wants to send as ${args.account ?? "?"}`, head, clip(String(args.text ?? ""), 1500), "Expires in 24 h."].filter(Boolean).join("\n\n");
}

/**
 * Messages to archive, mark as read or bin: the account, and the sender and subject of each
 * one the stored call names, as the API reads them (the arguments only carry ids).
 */
async function describeGmailTidy(deps: HeldActionsDeps, a: any): Promise<string> {
  const args = a.args ?? {};
  const ids: string[] = Array.isArray(args.ids) ? args.ids.map(String) : [];
  const words: Record<string, string> = { archive: "archive", read: "mark as read", trash: "move to the bin" };
  const notes: Record<string, string> = {
    archive: "They leave the inbox; they stay in All Mail and in searches.",
    read: "They stop showing as unread.",
    trash: "They go to the bin, which Gmail empties after 30 days.",
  };
  const unit = args.threads === true ? "conversation" : "message";
  let lines: string[] = [];
  try {
    const res = await fetch(`${deps.apiUrl}/api/security/actions/${a.id}/preview`, { headers: deps.apiHeaders(), signal: AbortSignal.timeout(60_000) });
    const p: any = res.ok ? await res.json() : null;
    const items: any[] = Array.isArray(p?.items) ? p.items : [];
    lines = items.slice(0, 20).map((m) => (m.missing ? `• (no longer there) ${m.id}` : `• ${clip(String(m.from || "?"), 60)} — ${clip(String(m.subject || "(no subject)"), 90)}`));
    if (items.length > 20) lines.push(`… and ${items.length - 20} more (the app shows them all).`);
  } catch { /* shown by id below */ }
  if (!lines.length) lines = [`The messages could not be read to show them here; their ids: ${clip(ids.join(", "), 600)}`];
  return [
    `⏸ Gmail — ${a.agentId} wants to ${words[String(args.action)] ?? String(args.action)} ${ids.length} ${unit}${ids.length === 1 ? "" : "s"} in ${args.account ?? "?"}`,
    lines.join("\n"),
    `${notes[String(args.action)] ?? ""} Expires in 24 h.`.trim(),
  ].join("\n\n");
}

/**
 * What in a new Drive file could make Google visit an address, taken by the API from the whole
 * text (the notice only carries its beginning). Without the API's answer the warning still goes.
 */
function driveReaches(a: any, p: any): string {
  if (a.toolName === "drive_append" || a.toolName === "drive_edit") {
    const formulas: string[] = a.args?.formulas === true ? [a.args.rows ?? a.args.values ?? []].flat(2).filter((c: unknown): c is string => typeof c === "string" && c.startsWith("=")) : [];
    return formulas.length ? ["⚠ It writes formulas: one can make Google visit an address. Check them before approving.", ...formulas.slice(0, 6).map((x) => `• ${clip(x.replace(/\s+/g, " "), 200)}`), ...(formulas.length > 6 ? [`… and ${formulas.length - 6} more: see them in the app.`] : [])].join("\n") : "";
  }
  if (a.toolName !== "drive_create" || !a.args?.text || !["document", "sheet"].includes(a.args?.kind)) return "";
  if (!p) return "⚠ Its text could not be checked here. If it has images, HTML or formulas, Google may visit the addresses in them when it opens the file: read it whole in the app before approving.";
  const all: string[] = Array.isArray(p.reaches) ? p.reaches.map(String) : [];
  if (!all.length) return "";
  return [
    "⚠ Its text has images, HTML or formulas: Google may visit the addresses in them when it opens the file. What was found:",
    ...all.slice(0, 6).map((x) => `• ${clip(x.replace(/\s+/g, " "), 200)}`),
    ...(all.length > 6 ? [`… and ${all.length - 6} more.`] : []),
    "An address can also be written in pieces that do not show here: read the whole text in the app before approving.",
  ].join("\n");
}

/** What a drive_edit or drive_append call puts inside a file, next to what is there now. */
function driveInside(a: any, p: any): string {
  const args = a.args ?? {};
  let cut = false;
  const q = (v: unknown, n = 80) => { const s = String(v ?? "").replace(/\s+/g, " "); if (s.length > n) cut = true; return clip(s, n) || "(empty)"; };
  const whole = (lines: string[]) => [...lines, ...(cut ? ["⚠ Some of it is cut here: read it whole in the app before approving."] : [])].filter(Boolean).join("\n");
  const tab = args.tab ? ` of the tab "${clip(String(args.tab), 80)}"` : "";
  if (a.toolName === "drive_append" && Array.isArray(args.rows)) {
    const rows: unknown[][] = args.rows;
    return whole([`Rows to add at the end${tab}: ${rows.length}`, ...rows.slice(0, 8).map((r) => `• ${q((Array.isArray(r) ? r : []).map((c) => q(c, 40)).join(" | "), 160)}`), ...(rows.length > 8 ? [`… and ${rows.length - 8} more: the app shows them all.`] : [])]);
  }
  if (a.toolName !== "drive_edit") return "";
  if (args.find !== undefined) {
    return whole([`Text to change${tab}: ${q(args.find, 400)}`, args.replace ? `New text: ${q(args.replace, 600)}` : "It is taken out.", p?.matches ? `It is there ${p.matches.count} time${p.matches.count === 1 ? "" : "s"}, and all of them change.` : ""]);
  }
  const list: any[] = Array.isArray(p?.cells?.list) ? p.cells.list : [];
  if (!list.length) return `Cells${tab}: ${q(args.range, 100)}. What they have now could not be read: see the new values in the app.`;
  return whole([`Cells in "${clip(String(p.cells.tab), 80)}" (now → then):`, ...list.slice(0, 12).map((c) => `• ${c.cell}: ${q(c.before, 60)}${c.wasFormula ? " (a formula)" : ""} → ${q(c.after, 60)}`), ...(list.length > 12 ? [`… and ${list.length - 12} more: the app shows them all.`] : [])]);
}

/**
 * A recipe an agent wrote, for a new service or a change to one. It is approved by reading it
 * whole (its image, what it asks for, every file it writes), which a message here cannot show:
 * it is announced with Reject alone, and approved in the app.
 */
export const isWrittenRecipe = (a: any): boolean => a?.toolName === "services_recipe_install";
const isDriveWrite = (a: any): boolean => ["drive_change", "drive_create", "drive_append", "drive_edit"].includes(a?.toolName);
/** Who else sees a file or a folder, as the API reads it: nobody, a list, or not told by Google. */
const seenBy = (others: unknown): string => (!Array.isArray(others) ? "Google does not say who else sees it" : others.length ? `seen by ${clip(others.slice(0, 5).map(String).join(", "), 200)}${others.length > 5 ? ` and ${others.length - 5} more` : ""}` : "only you see it");
/**
 * A change in Google Drive, or a new file in a folder other people see: the files by name (the
 * arguments only carry ids), where it goes, and who else sees that.
 */
async function describeDrive(deps: HeldActionsDeps, a: any): Promise<string> {
  const args = a.args ?? {};
  let p: any = null;
  try {
    const res = await fetch(`${deps.apiUrl}/api/security/actions/${a.id}/preview`, { headers: deps.apiHeaders(), signal: AbortSignal.timeout(90_000) });
    p = res.ok ? ((await res.json()) as any)?.drive ?? null : null;
  } catch { /* shown by id below */ }
  const files: any[] = Array.isArray(p?.files) ? p.files : [];
  const inside = a.toolName === "drive_append" || a.toolName === "drive_edit";
  const ids: string[] = inside ? [String(args.id ?? "")] : Array.isArray(args.ids) ? args.ids.map(String) : [];
  const words: Record<string, string> = { rename: "rename", move: "move", replace: "replace with a new version", trash: "move to the bin" };
  const lines = files.slice(0, 20).map((f) => (f.missing ? `• (no longer there) ${f.id}` : `• ${clip(String(f.name), 120)}${f.folder ? " (folder, with everything in it)" : ""}${Array.isArray(f.others) && !f.others.length ? "" : ` — ${seenBy(f.others)}`}`));
  if (files.length > 20) lines.push(`… and ${files.length - 20} more (the app shows them all).`);
  if (!lines.length && ids.length) lines.push(`The files could not be read to show them here; their ids: ${clip(ids.join(", "), 600)}`);
  const what = a.toolName === "drive_create" ? `create a ${String(args.kind ?? "file")}${args.name ? ` "${clip(String(args.name), 120)}"` : ""}` : inside ? (a.toolName === "drive_append" ? "add to a file" : "change what is in a file") : `${words[String(args.action)] ?? String(args.action)} ${ids.length} file${ids.length === 1 ? "" : "s"}`;
  const where = p?.account ?? args.account;
  return [
    `⏸ Google Drive — ${a.agentId} wants to ${what}${where ? ` in ${where}` : ""}`,
    p?.problem ? `⚠ ${clip(String(p.problem), 300)}` : "",
    p?.unread || (!p && a.toolName === "drive_create") ? "⚠ Google could not be asked about the folder or who sees it." : "",
    lines.join("\n"),
    args.action === "rename" ? `New name: ${clip(String(args.name ?? ""), 200)}` : "",
    p?.folder ? `${args.action === "move" ? "To the folder" : "In the folder"}: ${clip(String(p.folder.name), 120)} (${seenBy(p.folder.others)})` : args.folder ? `Folder: ${clip(String(args.folder), 200)}` : "",
    p?.source ? `File: ${clip(String(p.source.name), 120)}, ${Math.max(1, Math.round(Number(p.source.size) / 1024))} KB` : args.file ? `File: ${clip(String(args.file), 200)}` : "",
    driveInside(a, p),
    driveReaches(a, p),
    args.text ? clip(String(args.text), 1200) : "",
    String(args.text ?? "").length > 1200 ? `(${String(args.text).length - 1200} more characters are not shown here: the app shows the whole text.)` : "",
    `${args.action === "trash" ? "Google empties the bin after 30 days; until then you can recover them. " : ""}Expires in 24 h.`,
  ].filter(Boolean).join("\n\n");
}

/** A held project command or the start of a development server. */
const isProjectRun = (a: any): boolean => a?.toolName === "project_run" || (a?.toolName === "project_server" && String(a.args?.action ?? "start") === "start");

/**
 * A project command, as its card in the chat shows it: the command, where it runs, what it is
 * likely to download and how many of the agent's files it runs that are not accepted yet
 * (the API reads both from the project as it is now; without that answer the command still goes).
 */
async function describeProjectRun(deps: HeldActionsDeps, a: any): Promise<string> {
  const args = a.args ?? {};
  const server = a.toolName === "project_server";
  let p: any = null;
  try {
    const res = await fetch(`${deps.apiUrl}/api/security/actions/${a.id}/preview`, { headers: deps.apiHeaders(), signal: AbortSignal.timeout(30_000) });
    p = res.ok ? await res.json() : null;
  } catch { /* shown without it */ }
  const downloads: string[] = Array.isArray(p?.downloads) ? p.downloads.map(String).slice(0, 6) : [];
  const secrets: string[] = Array.isArray(p?.secrets) ? p.secrets.map(String).slice(0, 8) : [];
  const changed = Number(p?.changedTotal) || 0;
  return [
    `⏸ ${server ? `Development server "${clip(String(args.name ?? "server"), 60)}"` : "Project command"} — ${a.agentId} wants to ${server ? "leave this program running" : "run this"} on this computer${p?.project ? `, in the project "${clip(String(p.project), 80)}"` : ""}`,
    clip(String(args.command ?? ""), 1500),
    [`Folder: ${args.cwd ? clip(String(args.cwd), 200) : "the project's main folder"}`, !server && args.minutes ? `Time limit: ${Number(args.minutes)} min` : ""].filter(Boolean).join(" · "),
    downloads.length ? `⬇ Likely to download and install software from the internet: ${downloads.join(", ")}. What it brings runs with your user too.` : "",
    secrets.length ? `Your secrets files copied in while it runs (its code can read them): ${secrets.join(", ")}` : "",
    changed ? `It runs the project's code as the agent has it now, including ${changed} file${changed === 1 ? "" : "s"} it changed that you have not accepted yet (see them in the app).` : "",
    `It runs with your user and your installed tools, and can use the network: nothing isolates it from the rest of this computer. Expires in 24 h.`,
  ].filter(Boolean).join("\n\n");
}

/** The question an approved call waits on (Google's, before it sends, archives or bins), or null. */
function questionOf(a: any): { title: string; options: { value: string; label: string }[]; items: { message: string }[] } | null {
  const q = typeof a?.question === "string" ? JSON.parse(a.question) : a?.question;
  return q && Array.isArray(q.items) && q.items.length && Array.isArray(q.options) && q.options.length ? q : null;
}
/** Google writes its message in Markdown; here it goes as plain text. */
const plain = (s: unknown): string => String(s ?? "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/\\([^\sA-Za-z0-9])/g, "$1").trim();
function describeQuestion(a: any, q: NonNullable<ReturnType<typeof questionOf>>): string {
  const shown = q.items.slice(0, 10).map((i) => clip(plain(i.message), q.items.length > 1 ? 250 : 2000));
  return [
    `❓ Google asks you to confirm — ${a.agentId}, ${a.toolName}`,
    shown.join("\n\n"),
    q.items.length > shown.length ? `… and ${q.items.length - shown.length} more (the app shows them all).` : "",
    q.title,
    q.items.length > 1 ? `Your answer goes for all ${q.items.length}.` : "",
    "This is Google's own question, after your approval. Expires in 24 h.",
  ].filter(Boolean).join("\n\n");
}

function describe(a: any): string {
  if (a.toolName === "x_post" || isScheduledPost(a)) return describePost(a);
  if (a.toolName === "gmail_send") return describeGmailSend(a);
  if (a.toolName === "x_engage" || a.toolName === "x_users" || a.toolName === "x_dm") return describeXAct(a);
  const origins = (Array.isArray(a.origins) ? a.origins : []).map((o: any) => o?.ref ?? o?.tool).filter(Boolean).slice(0, 3);
  const args = a.args && typeof a.args === "object"
    ? Object.entries(a.args as Record<string, unknown>).slice(0, 6)
        .map(([k, v]) => `• ${k}: ${clip(typeof v === "string" ? v : JSON.stringify(v), 300)}`).join("\n")
    : "";
  return [
    `⏸ Held action — ${a.agentId} wants to run ${a.toolName}`,
    origins.length
      ? `It read outside content first (${origins.join(", ")}), so it was not run.`
      : "This action always waits for your approval, so it was not run.",
    args,
    "Expires in 24 h.",
  ].filter(Boolean).join("\n\n");
}

function describeWrittenRecipe(a: any): string {
  const r = typeof a.args?.recipe === "string" ? (() => { try { return JSON.parse(a.args.recipe); } catch { return {}; } })() : a.args?.recipe ?? {};
  const files = r?.files && typeof r.files === "object" ? Object.keys(r.files).length : 0;
  return [
    `⏸ Held action — ${a.agentId} proposes a Docker service from a recipe it wrote: ${clip(String(r?.name ?? r?.id ?? "?"), 80)} (image ${clip(String(r?.image ?? "?"), 120)})${files ? `, which writes ${files} file(s) into its volumes` : ""}.`,
    "Nobody at HydraOps reviewed the recipe. It is approved in the app, in the agent's chat, where the card shows it whole. From here it can only be rejected.",
    "Expires in 24 h.",
  ].join("\n\n");
}

/** Sends every held call not yet notified, with its buttons. */
async function notifyNew(deps: HeldActionsDeps): Promise<void> {
  const cfg = await deps.getConfig();
  const token = await deps.getToken();
  if (!cfg.enabled || !token || cfg.notifications?.heldActions === false || cfg.allowlist.length === 0) return;
  const fresh = await deps.db.select().from(pendingActions)
    .where(and(eq(pendingActions.status, "pending"), isNull(pendingActions.notifiedAt)));
  // A project can keep its approvals off Telegram: they wait in the app only.
  const quiet = fresh.some((a: any) => String(a.channel ?? "").startsWith("project:")) ? await projectChannelsQuietOnTelegram(deps.db).catch(() => new Set<string>()) : new Set<string>();
  for (const a of fresh) {
    // Mark first: a send failure must not turn into a message every 15 s.
    await deps.db.update(pendingActions).set({ notifiedAt: new Date() }).where(eq(pendingActions.id, a.id)).run();
    if (quiet.has(String(a.channel ?? ""))) continue;
    const question = questionOf(a);
    const reply_markup = question ? { inline_keyboard: question.options.map((o, i) => [{ text: o.label, callback_data: `held:q${i}:${a.id}` }]) } : isWrittenRecipe(a) ? { inline_keyboard: [[{ text: "❌ Reject", callback_data: `held:r:${a.id}` }]] } : {
      inline_keyboard: [
        [{ text: "✅ Approve", callback_data: `held:a:${a.id}` }, { text: "❌ Reject", callback_data: `held:r:${a.id}` }],
        // A post always asks, one by one: no task-wide approval for it. Nor for a project's command or server.
        ...(a.toolName === "x_post" || isScheduledPost(a) || isProjectRun(a) || a.toolName === "x_dm" || a.toolName === "gmail_send" || isDriveWrite(a) || (a.toolName === "git_sync" && a.args?.action === "push") || (a.toolName === "gmail_tidy" && a.args?.action === "trash") ? [] : [[{ text: "✅✅ Approve for the rest of the task", callback_data: `held:t:${a.id}` }]]),
      ],
    };
    const text = question ? describeQuestion(a, question) : a.toolName === "gmail_tidy" ? await describeGmailTidy(deps, a) : isDriveWrite(a) ? await describeDrive(deps, a) : isProjectRun(a) ? await describeProjectRun(deps, a) : isWrittenRecipe(a) ? describeWrittenRecipe(a) : describe(a);
    for (const chatId of cfg.allowlist) {
      try {
        const sent = await deps.tg(token, "sendMessage", { chat_id: chatId, text, reply_markup, disable_web_page_preview: true });
        if (sent?.message_id) {
          if (!sentNotices.has(a.id) && sentNotices.size >= MAX_TRACKED) sentNotices.delete(sentNotices.keys().next().value!);
          sentNotices.set(a.id, [...(sentNotices.get(a.id) ?? []), { chatId, messageId: sent.message_id, text }]);
        }
      } catch (e) {
        console.error(`[telegram-bot] held-action notice to ${chatId} failed`, e);
      }
    }
    console.log(`[telegram-bot] held action ${a.id} (${a.toolName}) sent to ${cfg.allowlist.length} chat(s)`);
  }
}

/** Takes the buttons off notices whose action was decided elsewhere (the app, or another chat). */
async function syncDecided(deps: HeldActionsDeps): Promise<void> {
  if (sentNotices.size === 0) return;
  const token = await deps.getToken();
  if (!token) return;
  const rows = await deps.db.select().from(pendingActions).where(inArray(pendingActions.id, [...sentNotices.keys()]));
  for (const a of rows) {
    // "approved" is a moment: wait for the worker's executed/failed so the notice says how it went.
    if (a.status === "pending" || a.status === "approved") continue;
    const notices = sentNotices.get(a.id) ?? [];
    sentNotices.delete(a.id);
    for (const n of notices) {
      await deps.tg(token, "editMessageText", {
        chat_id: n.chatId, message_id: n.messageId,
        text: `${n.text}\n\n${outcomeLine(a.status, a.result)}`, disable_web_page_preview: true,
      }).catch(() => {});
    }
    // A call that ran means the agent may pick the task up again: watch for its reply.
    if ((a.status === "executed" || a.status === "failed") && notices.length) {
      const entry = awaitingContinuation.get(a.taskId) ?? { chats: new Set<number>(), agent: String(a.agentId), since: Date.now() };
      for (const n of notices) entry.chats.add(n.chatId);
      awaitingContinuation.set(a.taskId, entry);
    }
  }
}

/** Sends the agent's continuation reply to the chats that approved from Telegram. */
async function deliverContinuations(deps: HeldActionsDeps): Promise<void> {
  if (awaitingContinuation.size === 0) return;
  const now = Date.now();
  for (const [taskId, entry] of awaitingContinuation) if (now - entry.since > CONTINUATION_WAIT_MS) awaitingContinuation.delete(taskId);
  if (awaitingContinuation.size === 0) return;
  const token = await deps.getToken();
  if (!token) return;
  const rows = await deps.db.select().from(tasks).where(inArray(tasks.continuationOf, [...awaitingContinuation.keys()]));
  for (const t of rows) {
    if (t.status !== "completed" && t.status !== "failed") continue;
    const entry = awaitingContinuation.get(String(t.continuationOf));
    if (!entry) continue;
    awaitingContinuation.delete(String(t.continuationOf));
    const meta = (t.resultMeta || {}) as any;
    const body = t.status === "completed" ? (meta.text || "(the agent returned an empty reply)") : `The task failed: ${meta.error || "unknown error"}`;
    for (const chatId of entry.chats) {
      await deps.tg(token, "sendMessage", { chat_id: chatId, text: `↳ ${entry.agent} continues:\n\n${clip(String(body), 3500)}`, disable_web_page_preview: true }).catch(() => {});
    }
  }
}

export function startHeldActionsNotifier(deps: HeldActionsDeps): void {
  const tick = () => Promise.all([notifyNew(deps), syncDecided(deps), deliverContinuations(deps)]).catch((e) => console.error("[telegram-bot] held actions poll failed", e));
  setTimeout(tick, 5_000);
  setInterval(tick, POLL_MS);
}

/**
 * A button press. Returns true when the update was ours (handled or refused). Only an
 * allowlisted user can decide; the message is edited to show the outcome so the buttons
 * cannot be pressed twice.
 */
export async function handleHeldActionCallback(deps: HeldActionsDeps, token: string, allowlist: number[], cq: any): Promise<boolean> {
  const m = typeof cq?.data === "string" ? cq.data.match(CALLBACK) : null;
  if (!m) return false;
  const answer = (text: string) => deps.tg(token, "answerCallbackQuery", { callback_query_id: cq.id, text }).catch(() => {});
  if (!allowlist.includes(cq.from?.id)) {
    await answer("🔒 Not authorized.");
    return true;
  }
  const kind = m[1].toLowerCase();
  const decision = kind === "r" ? "reject" : "approve";
  // A message sent by an earlier version may still carry Approve for a recipe an agent wrote.
  if (decision === "approve") {
    const [row] = await deps.db.select().from(pendingActions).where(eq(pendingActions.id, m[2]));
    if (isWrittenRecipe(row)) { await answer("This one is approved in the app, where the card shows the whole recipe."); return true; }
  }
  let outcome: string;
  try {
    let choice: { value: string; label: string } | undefined;
    if (kind.startsWith("q")) {
      const [row] = await deps.db.select().from(pendingActions).where(eq(pendingActions.id, m[2]));
      choice = questionOf(row)?.options[Number(kind.slice(1))];
    }
    const res = await fetch(`${deps.apiUrl}/api/security/actions/${m[2]}/${decision}`, {
      method: "POST",
      headers: deps.apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(kind === "t" ? { scope: "task" } : choice ? { choice: choice.value } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && choice) outcome = `Answered to Google: ${choice.label}`;
    else if (res.ok) outcome = kind === "t" ? "✅✅ Approved for the rest of the task — this tool will not ask again in it." : decision === "approve" ? "✅ Approved — the agent's worker is running it." : "❌ Rejected — it will not run.";
    else if (data?.error === "already_decided") outcome = `Already decided (${data?.action?.status ?? "done"}).`;
    else if (data?.error === "question_waiting") outcome = "Already approved: Google's question about it is waiting for your answer.";
    else if (data?.error === "expired") outcome = "⌛ Expired — it will not run.";
    else outcome = `⚠️ Could not ${decision}: ${data?.error ?? res.status}`;
  } catch (e: any) {
    outcome = `⚠️ Could not reach HydraOps: ${e?.message ?? e}`;
  }
  await answer(outcome);
  const msg = cq.message;
  const tracked = sentNotices.get(m[2]);
  if (tracked && msg?.message_id) {
    const rest = tracked.filter((n) => !(n.chatId === msg.chat?.id && n.messageId === msg.message_id));
    if (rest.length) sentNotices.set(m[2], rest); else sentNotices.delete(m[2]);
  }
  if (msg?.chat?.id && msg?.message_id) {
    await deps.tg(token, "editMessageText", {
      chat_id: msg.chat.id, message_id: msg.message_id,
      text: `${msg.text ?? ""}\n\n${outcome}`, disable_web_page_preview: true,
    }).catch(() => {});
  }
  return true;
}
