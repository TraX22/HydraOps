/**
 * gmail-mcp.ts — Gmail through Google's own MCP server.
 *
 * From February 2027 Google's terms ask a tool driven by an AI agent to reach Gmail through
 * its MCP servers, not by calling the Gmail API directly. This file is that road: a client
 * for Google's server, and the translation of what it answers into the shapes the Gmail API
 * gives, so the rest of HydraOps (the table of operations in gmail-ops.ts, the API, the tools)
 * reads mail the same way whichever road an account is on.
 *
 * The server speaks a stateless form of MCP (protocol 2026-07-28) that the MCP SDK does not:
 * no initialize session, the client's version, name and capabilities in `params._meta` of
 * every request, and headers that repeat the method and the tool's name. A request without
 * them is refused ("Header missing", "Header mismatch"). So the requests are made here, by
 * hand, and nothing of it leaks past this file.
 *
 * Only an OAuth client marked "Use this client for an AI-powered agent", in a project with
 * the Gmail MCP API enabled, is accepted. An account connected with another client is
 * refused, and stays on the Gmail API (see gmail.ts).
 */

const mcpBase = () => (process.env.GOOGLE_GMAIL_MCP_BASE || "https://gmailmcp.googleapis.com/mcp/v1").replace(/\/$/, "");
const PROTOCOL = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
  "io.modelcontextprotocol/clientInfo": { name: "HydraOps", version: "1" },
  // Form elicitation is how the server asks the user to confirm; declared so a call that needs
  // it is answered with the question and not with "this client does not support it".
  "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
};

/**
 * A failure of the server: `refused` when it does not take this account's token at all,
 * `unreachable` when it gave no answer of its own (no network, a timeout, a 5xx).
 */
export class GmailMcpError extends Error {
  constructor(public kind: "refused" | "unreachable" | "not_found" | "rate_limited" | "needs_confirmation" | "failed", message: string, public status = 502) { super(message); }
  /** The call was sent and no answer came in time: whether the server did it is not known. */
  timedOut = false;
  /** With `needs_confirmation`: what Google asks the user. Not set when it is a question HydraOps cannot show. */
  question?: GoogleQuestion;
}

/** What Google asks the user before a call runs, as its server words it, and the state that goes back with the answer. */
export interface GoogleQuestion { message: string; title: string; options: { value: string; label: string }[]; state: string }
/** The user's answer to it: one of the question's own options. */
export interface GoogleAnswer { state: string; choice: string }

const textOfResult = (result: any): string => (Array.isArray(result?.content) ? result.content : []).filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? "")).join("\n").trim();

/** One request to the server; the answer may come as JSON or as an event stream with one message. */
async function rpc(token: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL, "Mcp-Method": method,
  };
  if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
  const res = await fetch(mcpBase(), { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  const data = /^(event|data):/m.test(text) ? text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("") : text;
  let body: any = null;
  try { body = JSON.parse(data); } catch { /* not JSON: told by the status */ }
  return { status: res.status, body };
}

/**
 * One tool of the server, as the account the token belongs to.
 *
 * Google asks the user to confirm some calls (sending to someone else, archiving, the bin): the
 * answer is then not the tool's but a question, `input_required`, with a message and the choices
 * it takes. Nothing has run. The question is the user's to answer, so it is never answered here:
 * the call fails as `needs_confirmation` with the question, HydraOps shows it, and the same call
 * made again with `answer` carries the option the user chose.
 */
export async function runTool(token: string, name: string, args: Record<string, unknown>, opts: { answer?: GoogleAnswer; timeoutMs?: number } = {}): Promise<any> {
  const reply = opts.answer ? { requestState: opts.answer.state, inputResponses: { approval_choice: { action: "accept", content: { approval_choice: opts.answer.choice } } } } : {};
  const result = await once(token, name, { name, arguments: args, ...reply }, opts.timeoutMs ?? 60_000);
  if (result?.resultType !== "input_required") return dataOf(result);
  const question = questionOf(result);
  const err = new GmailMcpError("needs_confirmation", `Google asks the user to confirm this (${question?.title || name}).`, 409);
  err.question = question;
  throw err;
}
/** The question of an `input_required` result; undefined when it is not the one known here (one choice among options). */
function questionOf(result: any): GoogleQuestion | undefined {
  const requests = result?.inputRequests && typeof result.inputRequests === "object" ? result.inputRequests : {};
  const params = requests.approval_choice?.params;
  const choice = params?.requestedSchema?.properties?.approval_choice;
  const values: string[] = Array.isArray(choice?.enum) ? choice.enum.filter((v: unknown) => typeof v === "string" && /^[A-Z][A-Z0-9_]{0,60}$/.test(v)) : [];
  if (Object.keys(requests).length !== 1 || !values.length || values.length !== choice.enum.length || typeof result.requestState !== "string" || !result.requestState) return undefined;
  const names: unknown[] = Array.isArray(choice.enumNames) ? choice.enumNames : [];
  const words = (v: string) => { const s = v.toLowerCase().replace(/_/g, " "); return s[0].toUpperCase() + s.slice(1); };
  return {
    message: String(params.message ?? "").slice(0, 20_000),
    title: String(choice.title ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    options: values.map((value, i) => ({ value, label: String(names[i] ?? "").trim().slice(0, 120) || words(value) })),
    state: result.requestState,
  };
}
const dataOf = (result: any): any => {
  if (result?.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
  try { const o = JSON.parse(textOfResult(result) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; }
};
/** A tool with no confirmation to give: reading. */
export async function callTool(token: string, name: string, args: Record<string, unknown>, timeoutMs = 60_000): Promise<any> {
  return runTool(token, name, args, { timeoutMs });
}

/** One tools/call: the result as it came (the tool's, or a question), or the failure it is. */
async function once(token: string, name: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
  let r: { status: number; body: any };
  try { r = await rpc(token, "tools/call", params, timeoutMs); }
  catch (e: any) {
    const timedOut = e?.name === "TimeoutError";
    const err = new GmailMcpError("unreachable", `Google's Gmail MCP server did not answer (${timedOut ? "timed out" : e?.message ?? e}).`, 503);
    err.timedOut = timedOut;
    throw err;
  }
  const result = r.body?.result;
  const said = (textOfResult(result) || String(r.body?.error?.message ?? "")).slice(0, 300);
  // The token is not taken: the client is not marked as an agent, the Gmail MCP API is not
  // enabled in its project, or the sign-in lacks a permission the tool needs.
  if (r.status === 401 || r.status === 403) throw new GmailMcpError("refused", said || `Google's Gmail MCP server refused the connection (${r.status}).`, r.status);
  // A 5xx is the server (or what stands in front of it) in trouble, not its word on this account.
  if (r.status >= 500) throw new GmailMcpError("unreachable", `Google's Gmail MCP server is not answering for the moment (${r.status}${said ? `: ${said.slice(0, 120)}` : ""}).`, 503);
  if (r.status === 429) throw new GmailMcpError("rate_limited", said || "Google is rate limiting this for the moment.", 429);
  if (r.status === 404 || ((result?.isError || r.body?.error) && /not found|no such|does not exist/i.test(said))) throw new GmailMcpError("not_found", said || "Not found.", 404);
  if (r.body?.error) throw new GmailMcpError("failed", said || `Google's Gmail MCP server answered an error (${r.body.error.code ?? r.status}).`, r.status >= 400 ? r.status : 502);
  if (!result) throw new GmailMcpError("failed", `Google's Gmail MCP server gave no answer (${r.status}).`, 502);
  if (result.isError) throw new GmailMcpError("failed", said || `${name} failed.`, 502);
  return result;
}

// ─── From the server's shapes to the Gmail API's ───────────────────────────

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? "")).filter(Boolean) : []);
const b64url = (s: string) => Buffer.from(s, "utf-8").toString("base64url");

/** An address as a header shows it: with the name the server knows for it. */
function withName(address: string, names: Map<string, string>): string {
  const name = names.get(address.toLowerCase());
  if (!name || name === address) return address;
  // A name with a comma, a quote or an angle bracket is quoted; a quote inside it is escaped.
  const safe = /[",<>()@:;\\]/.test(name) ? `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : name;
  return `${safe} <${address}>`;
}

/** The date as a mail header writes it. */
function headerDate(m: any): string {
  const at = Number(m?.internalDate);
  const d = Number.isFinite(at) && at > 0 ? new Date(at) : new Date(str(m?.date));
  return Number.isNaN(d.getTime()) ? "" : d.toUTCString().replace("GMT", "+0000");
}

/**
 * A message as the Gmail API gives it with format=full: ids, labels, snippet, and a payload
 * with the headers HydraOps reads (From, To, Cc, Bcc, Subject, Date, Message-ID), the text as
 * parts, and each attachment as a part that names it. The server gives no way to fetch an
 * attachment's content, so its part carries the id and no size.
 */
export function toApiMessage(m: any): any {
  const names = new Map<string, string>();
  for (const a of Array.isArray(m?.addressDisplayNames) ? m.addressDisplayNames : []) if (str(a?.emailAddress) && str(a?.displayName)) names.set(str(a.emailAddress).toLowerCase(), str(a.displayName));
  const addresses = (v: unknown) => list(v).map((a) => withName(a, names)).join(", ");
  const headers: { name: string; value: string }[] = [];
  const add = (name: string, value: string) => { if (value) headers.push({ name, value }); };
  add("From", str(m?.sender) ? withName(str(m.sender), names) : "");
  add("To", addresses(m?.toRecipients));
  add("Cc", addresses(m?.ccRecipients));
  add("Bcc", addresses(m?.bccRecipients));
  add("Subject", str(m?.subject));
  add("Date", headerDate(m));
  add("Message-ID", str(m?.originalMessageId));
  const plain = str(m?.plaintextBody), html = str(m?.htmlBody);
  const texts = [
    ...(plain ? [{ partId: "0", mimeType: "text/plain", filename: "", headers: [], body: { size: Buffer.byteLength(plain), data: b64url(plain) } }] : []),
    ...(html ? [{ partId: plain ? "1" : "0", mimeType: "text/html", filename: "", headers: [], body: { size: Buffer.byteLength(html), data: b64url(html) } }] : []),
  ];
  const files = (Array.isArray(m?.attachments) ? m.attachments : []).filter((a: any) => str(a?.id)).map((a: any, i: number) => ({
    partId: str(a.partId) || String(texts.length + i), mimeType: str(a.mimeType) || "application/octet-stream", filename: str(a.filename) || "attachment", headers: [], body: { attachmentId: str(a.id), size: 0, unreadable: true },
  }));
  const parts = [...texts, ...files];
  const payload = parts.length === 1 && !files.length
    ? { mimeType: parts[0].mimeType, filename: "", headers, body: parts[0].body }
    : { mimeType: files.length ? "multipart/mixed" : "multipart/alternative", filename: "", headers, body: { size: 0 }, ...(parts.length ? { parts } : {}) };
  const size = Number(m?.sizeEstimate);
  return {
    id: str(m?.id), threadId: str(m?.threadId) || str(m?.id), labelIds: list(m?.labelIds), snippet: str(m?.snippet),
    ...(str(m?.historyId) ? { historyId: str(m.historyId) } : {}), ...(str(m?.internalDate) ? { internalDate: str(m.internalDate) } : {}),
    ...(Number.isFinite(size) && size > 0 ? { sizeEstimate: size } : {}), payload,
  };
}

// The server's METADATA_ONLY leaves the subject and the snippet out; its MINIMAL has them, with
// the sender and the recipients, and no body: that is what the Gmail API's "metadata" is read for.
const FORMATS: Record<string, string> = { full: "FULL_CONTENT", metadata: "MINIMAL", minimal: "MINIMAL" };

/**
 * The server's search finds nothing for a date given as seconds ("after:1794000000"), which the
 * Gmail API takes and HydraOps' new-mail check writes. Such a term is rewritten as a day, wide
 * enough for any time zone (the day before for after:, two days later for before:). The exact
 * moments are returned too: a result that carries its date is checked against them. The
 * server's search gives none today (2026-12), so what it returns for such a query may reach a
 * day further back than asked; HydraOps' new-mail check looks at each message's date itself.
 */
export function datesAsDays(q: string): { query: string; after?: number; before?: number } {
  let after: number | undefined, before: number | undefined;
  const day = (ms: number) => { const d = new Date(ms); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
  const query = q.replace(/(^|[\s(])(after|before):(\d{9,11})(?=$|[\s)])/g, (_all, lead: string, which: string, secs: string) => {
    const ms = Number(secs) * 1000;
    if (which === "after") { after = Math.max(after ?? 0, ms); return `${lead}after:${day(ms - 86_400_000)}`; }
    before = Math.min(before ?? Infinity, ms); return `${lead}before:${day(ms + 2 * 86_400_000)}`;
  });
  return { query, ...(after !== undefined ? { after } : {}), ...(before !== undefined ? { before } : {}) };
}
const pageSize = (v: unknown, max = 50) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 20; };
const count = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };

/**
 * The reading operations of gmail-ops.ts that the server can answer, each as the tool that
 * answers it and the Gmail API's shape of the answer. An operation that is not here (the
 * content of an attachment, the history, the profile) has no tool on the server.
 */
export function canRead(op: string, p: Record<string, unknown>): boolean {
  if (!["labels", "messages", "message", "threads", "thread", "drafts", "draft"].includes(op)) return false;
  if ((op === "message" || op === "thread" || op === "draft") && str(p.format) === "raw") return false;
  // The server gives the sender, the recipients, the subject and the date, and no other header:
  // a read that asks for one by name (Message-ID and References, to thread a reply) is not its to answer.
  const asked = Array.isArray(p.metadataHeaders) ? p.metadataHeaders.map(String) : str(p.metadataHeaders).split(",");
  if (asked.map((h) => h.trim().toLowerCase()).filter(Boolean).some((h) => !["from", "to", "cc", "bcc", "subject", "date"].includes(h))) return false;
  return true;
}

/** Gmail's search terms for the labels the Gmail API takes as ids. */
const LABEL_TERMS: Record<string, string> = { INBOX: "in:inbox", UNREAD: "is:unread", STARRED: "is:starred", IMPORTANT: "is:important", SENT: "in:sent", DRAFT: "in:draft", TRASH: "in:trash", SPAM: "in:spam", CHAT: "in:chats" };
/**
 * The server's search has no "only these label ids": they become terms of the query. A system
 * label has its own term; a user label is searched by name, which is looked up (`label:` takes
 * the name with spaces and slashes as hyphens).
 */
async function labelTerms(token: string, raw: unknown): Promise<string> {
  const ids = (Array.isArray(raw) ? raw.map(String) : str(raw).split(",")).map((x) => x.trim()).filter(Boolean).slice(0, 20);
  if (!ids.length) return "";
  let names: Map<string, string> | undefined;
  const terms: string[] = [];
  for (const id of ids) {
    if (LABEL_TERMS[id]) { terms.push(LABEL_TERMS[id]); continue; }
    if (/^CATEGORY_[A-Z]+$/.test(id)) { terms.push(`category:${id.slice(9).toLowerCase()}`); continue; }
    if (!names) { const out = await callTool(token, "list_labels", {}); names = new Map((Array.isArray(out?.labels) ? out.labels : []).map((l: any) => [str(l?.labelId), str(l?.name)])); }
    const name = names.get(id);
    if (!name) throw new GmailMcpError("failed", `"${id.slice(0, 40)}" is not a label of this account.`, 400);
    terms.push(`label:${name.trim().replace(/[\s/]+/g, "-").replace(/["(){}]/g, "")}`);
  }
  return terms.join(" ");
}

export async function readOp(token: string, op: string, p: Record<string, unknown>): Promise<any> {
  const narrowed = op === "messages" || op === "threads" ? await labelTerms(token, p.labelIds) : "";
  const dated = datesAsDays([str(p.q), narrowed].filter(Boolean).join(" "));
  const search = () => ({ ...(dated.query ? { query: dated.query.slice(0, 2048) } : {}), pageSize: pageSize(p.maxResults), ...(str(p.pageToken) ? { pageToken: str(p.pageToken) } : {}), ...(String(p.includeSpamTrash) === "true" ? { includeTrash: true } : {}),
    // Each thread with its most recent message.
    view: "THREAD_VIEW_SUMMARY" });
  // A message the widened day let in, from outside the moments asked for, is dropped (one with no readable date is kept).
  const inTime = (m: any) => { const at = new Date(str(m?.date)).getTime(); return Number.isNaN(at) || ((dated.after === undefined || at > dated.after) && (dated.before === undefined || at < dated.before)); };
  const format = () => ({ messageFormat: FORMATS[str(p.format) || "full"] ?? "FULL_CONTENT" });
  if (op === "labels") {
    const out = await callTool(token, "list_labels", {});
    return { labels: (Array.isArray(out?.labels) ? out.labels : []).map((l: any) => ({
      id: str(l?.labelId), name: str(l?.name), type: str(l?.labelType) === "SYSTEM" ? "system" : "user",
      ...(l?.messagesTotal !== undefined ? { messagesTotal: count(l.messagesTotal), messagesUnread: count(l.messagesUnread), threadsTotal: count(l.threadsTotal), threadsUnread: count(l.threadsUnread) } : {}),
    })).filter((l: any) => l.id) };
  }
  if (op === "messages" || op === "threads") {
    const out = await callTool(token, "search_threads", search());
    const threads: any[] = (Array.isArray(out?.threads) ? out.threads : []).map((t: any) => ({ ...t, messages: (Array.isArray(t?.messages) ? t.messages : []).filter(inTime) })).filter((t: any) => t.messages.length);
    const next = str(out?.nextPageToken) ? { nextPageToken: str(out.nextPageToken) } : {};
    if (op === "threads") return { threads: threads.filter((t) => str(t?.id)).map((t) => ({ id: str(t.id), snippet: str((Array.isArray(t.messages) ? t.messages : []).at(-1)?.snippet) })), resultSizeEstimate: dated.after === undefined && dated.before === undefined ? Math.max(count(out?.resultCountEstimate), threads.length) : threads.length, ...next };
    // The server lists threads, newest first, each with the messages of it that it chose to
    // show (in practice the latest one); the Gmail API lists every matching message. So a
    // thread with two matching messages gives one here: the newest, which is what is new.
    const when = (m: any) => { const at = new Date(str(m?.date)).getTime(); return Number.isNaN(at) ? 0 : at; };
    const found = threads.flatMap((t) => (Array.isArray(t?.messages) ? t.messages : []).filter((m: any) => str(m?.id)).map((m: any) => ({ id: str(m.id), threadId: str(m.threadId) || str(t.id), at: when(m) })));
    // Newest first, as the Gmail API lists them, when the server dates them; otherwise in its own order, which is close to that.
    const messages = (found.every((m) => m.at > 0) ? [...found].sort((a, b) => b.at - a.at) : found).map(({ id, threadId }) => ({ id, threadId }));
    return { messages, resultSizeEstimate: dated.after === undefined && dated.before === undefined ? Math.max(count(out?.resultCountEstimate), messages.length) : messages.length, ...next };
  }
  if (op === "message") return toApiMessage(await callTool(token, "get_message", { messageId: str(p.id), ...format() }));
  if (op === "thread") {
    const out = await callTool(token, "get_thread", { threadId: str(p.id), ...format() });
    return { id: str(out?.id) || str(p.id), messages: (Array.isArray(out?.messages) ? out.messages : []).map(toApiMessage) };
  }
  if (op === "drafts") {
    const out = await callTool(token, "list_drafts", { ...(str(p.q) ? { query: str(p.q).slice(0, 2048) } : {}), pageSize: pageSize(p.maxResults), ...(str(p.pageToken) ? { pageToken: str(p.pageToken) } : {}) });
    const drafts: any[] = Array.isArray(out?.drafts) ? out.drafts : [];
    return { drafts: drafts.filter((d) => str(d?.id)).map((d) => ({ id: str(d.id), message: { id: str(d.messageId), threadId: str(d.threadId) } })), resultSizeEstimate: drafts.length, ...(str(out?.nextPageToken) ? { nextPageToken: str(out.nextPageToken) } : {}) };
  }
  if (op === "draft") {
    const out = await callTool(token, "get_draft", { draftId: str(p.id), ...format() });
    return { id: str(out?.id) || str(p.id), message: toApiMessage({ ...out, id: str(out?.messageId), labelIds: list(out?.labelIds).length ? out.labelIds : ["DRAFT"] }) };
  }
  throw new GmailMcpError("failed", `${op} is not read through Google's Gmail MCP server.`);
}

// ─── Writing ────────────────────────────────────────────────────────────────

/** The writing operations of gmail-ops.ts the server can do. Deleting a draft has no tool. */
export function canWrite(op: string): boolean {
  return ["message_modify", "thread_modify", "message_trash", "message_untrash", "thread_trash", "thread_untrash", "label_create"].includes(op);
}

/**
 * A change to labels, the bin, or a new label, through the server: the Gmail API's shape of the
 * answer. `answer` is the user's, when Google asked about this very change before.
 */
export async function writeOp(token: string, op: string, p: { id?: string; add?: string[]; remove?: string[]; name?: string }, answer?: GoogleAnswer): Promise<any> {
  const id = str(p.id);
  const run = (name: string, args: Record<string, unknown>) => runTool(token, name, args, { answer });
  if (op === "message_modify") {
    const out = await run("update_message_labels", { messageId: id, ...(p.add?.length ? { addLabelIds: p.add } : {}), ...(p.remove?.length ? { removeLabelIds: p.remove } : {}) });
    return { id, ...(Array.isArray(out?.labelIds) ? { labelIds: list(out.labelIds) } : {}) };
  }
  if (op === "thread_modify") {
    // The server adds and removes in two tools; what is taken off goes first, as a move reads.
    if (p.remove?.length) await run("unlabel_thread", { threadId: id, labelIds: p.remove });
    if (p.add?.length) await runTool(token, "label_thread", { threadId: id, labelIds: p.add }, p.remove?.length ? {} : { answer });
    return { id };
  }
  const bin: Record<string, [string, string]> = { message_trash: ["trash_message", "messageId"], message_untrash: ["untrash_message", "messageId"], thread_trash: ["trash_thread", "threadId"], thread_untrash: ["untrash_thread", "threadId"] };
  if (bin[op]) { await run(bin[op][0], { [bin[op][1]]: id }); return { id }; }
  if (op === "label_create") {
    const out = await run("create_label", { displayName: str(p.name), labelListVisibility: "LABEL_SHOW", messageListVisibility: "SHOW" });
    return { id: str(out?.labelId), name: str(out?.name) || str(out?.displayName) || str(p.name), type: "user" };
  }
  throw new GmailMcpError("failed", `${op} is not done through Google's Gmail MCP server.`);
}

/** A message as HydraOps' compose checked it: plain addresses, text, files read from the uploads folder. */
export interface McpMessage {
  to: string[]; cc: string[]; bcc: string[]; subject: string; text: string;
  files: { name: string; type: string; bytes: Buffer }[];
  replyTo?: string; forward?: string; draftId?: string;
}
export interface McpComposed { id: string; messageId?: string; threadId?: string; to: string[]; cc: string[]; bcc: string[]; subject: string; notes: string[] }

/**
 * A draft saved or changed, or a message sent, through the server's own tools: a new message
 * with send_message, an answer with reply (Google threads it and, with no recipient given,
 * answers the sender), a forward with forward (Google brings the original and its attachments).
 * A draft that forwards has no tool: it is a draft that quotes the original's text, without the
 * original's attachments, and says so in `notes`.
 */
export async function composeOp(token: string, kind: "draft" | "draft_update" | "send", m: McpMessage, answer?: GoogleAnswer): Promise<McpComposed> {
  const attachments = m.files.map((f) => ({ filename: f.name, mimeType: f.type, content: f.bytes.toString("base64"), inline: false }));
  const who = { ...(m.to.length ? { to: m.to } : {}), ...(m.cc.length ? { cc: m.cc } : {}), ...(m.bcc.length ? { bcc: m.bcc } : {}) };
  const files = attachments.length ? { attachments } : {};
  const notes: string[] = [];
  let subject = m.subject, text = m.text, to = m.to;
  let name: string, args: Record<string, unknown>;
  if (kind === "send" && m.forward) {
    if (m.subject) notes.push("the subject is the original's, as Gmail forwards it");
    name = "forward"; args = { messageId: m.forward, ...who, ...(text ? { forwardText: text } : {}), ...files };
  } else if (kind === "send" && m.replyTo) {
    if (m.subject) notes.push("the subject is the thread's, as Gmail answers it");
    name = "reply"; args = { messageId: m.replyTo, body: text, ...who, ...files };
  } else if (kind === "send") {
    name = "send_message"; args = { ...who, subject, body: text, ...files };
  } else {
    // A draft. One that answers or forwards takes from the original what was not given.
    const origId = m.replyTo || m.forward;
    if (origId && kind === "draft") {
      const orig = await callTool(token, "get_message", { messageId: origId, messageFormat: m.forward ? "FULL_CONTENT" : "MINIMAL" });
      const theirs = str(orig?.subject);
      if (m.replyTo) {
        if (!subject) subject = /^re:/i.test(theirs) ? theirs : `Re: ${theirs}`.trim();
        if (!to.length && str(orig?.sender)) to = [str(orig.sender)];
      } else {
        if (!subject) subject = /^fwd?:/i.test(theirs) ? theirs : `Fwd: ${theirs}`.trim();
        const quoted = ["---------- Forwarded message ----------", `From: ${str(orig?.sender)}`, `Date: ${str(orig?.date)}`, `Subject: ${theirs}`, `To: ${list(orig?.toRecipients).join(", ")}`, ...(list(orig?.ccRecipients).length ? [`Cc: ${list(orig.ccRecipients).join(", ")}`] : []), "", str(orig?.plaintextBody)].join("\n");
        text = text ? `${text}\n\n${quoted}` : quoted;
        if (Array.isArray(orig?.attachments) && orig.attachments.length) notes.push(`the original's ${orig.attachments.length} attachment(s) are not in this draft: Gmail's forward brings them when the message is sent with forward, not saved as a draft`);
      }
    }
    const fields = { ...(to.length ? { to } : {}), ...(m.cc.length ? { cc: m.cc } : {}), ...(m.bcc.length ? { bcc: m.bcc } : {}), ...(subject ? { subject } : {}), ...(text ? { body: text } : {}), ...files };
    if (kind === "draft") { name = "create_draft"; args = { ...fields, ...(m.replyTo ? { replyToMessageId: m.replyTo } : {}) }; }
    else { name = "update_draft"; args = { draftId: str(m.draftId), ...fields }; }
  }
  // Bigger than a read: attachments travel inside the call.
  let out = (await runTool(token, name, args, { answer, timeoutMs: 110_000 })) ?? {};
  const draft = kind !== "send";
  // The server answers a reply or a forward with ids alone: who it went to and under which
  // subject are read from the message it sent, so the agent can tell the user.
  if (!draft && str(out.id) && (!str(out.subject) || (!to.length && !list(out.toRecipients).length))) {
    try { out = { ...(await callTool(token, "get_message", { messageId: str(out.id), messageFormat: "MINIMAL" })), ...out }; } catch { /* sent all the same */ }
  }
  return {
    id: str(out.id) || (draft ? str(m.draftId) : ""), messageId: draft ? str(out.messageId) || undefined : str(out.id) || undefined, threadId: str(out.threadId) || undefined,
    to: list(out.toRecipients).length ? list(out.toRecipients) : to, cc: list(out.ccRecipients).length ? list(out.ccRecipients) : m.cc, bcc: m.bcc,
    subject: str(out.subject) || subject, notes,
  };
}
