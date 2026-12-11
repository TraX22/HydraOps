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
  // Form elicitation is how the server asks for a confirmation; declared so a call that needs
  // one is answered with the question and not with "this client does not support it".
  "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
};

/** A failure of the server: `refused` when it does not take this account's token at all. */
export class GmailMcpError extends Error {
  constructor(public kind: "refused" | "not_found" | "rate_limited" | "failed", message: string, public status = 502) { super(message); }
}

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
 * One tool of the server, as the account the token belongs to. Returns the tool's structured
 * answer. A confirmation the server asks for is not answered here: reading asks for none, and
 * the calls that do are another matter (the caller would get `needs_confirmation`).
 */
export async function callTool(token: string, name: string, args: Record<string, unknown>, timeoutMs = 60_000): Promise<any> {
  let r: { status: number; body: any };
  try { r = await rpc(token, "tools/call", { name, arguments: args }, timeoutMs); }
  catch (e: any) { throw new GmailMcpError("failed", `Google's Gmail MCP server did not answer (${e?.name === "TimeoutError" ? "timed out" : e?.message ?? e}).`, 503); }
  const result = r.body?.result;
  const said = (textOfResult(result) || String(r.body?.error?.message ?? "")).slice(0, 300);
  // The token is not taken: the client is not marked as an agent, the Gmail MCP API is not
  // enabled in its project, or the sign-in lacks a permission the tool needs.
  if (r.status === 401 || r.status === 403) throw new GmailMcpError("refused", said || `Google's Gmail MCP server refused the connection (${r.status}).`, r.status);
  if (r.status === 429) throw new GmailMcpError("rate_limited", said || "Google is rate limiting this for the moment.", 429);
  if (r.status === 404 || ((result?.isError || r.body?.error) && /not found|no such|does not exist/i.test(said))) throw new GmailMcpError("not_found", said || "Not found.", 404);
  if (r.body?.error) throw new GmailMcpError("failed", said || `Google's Gmail MCP server answered an error (${r.body.error.code ?? r.status}).`, r.status >= 400 ? r.status : 502);
  if (!result) throw new GmailMcpError("failed", `Google's Gmail MCP server gave no answer (${r.status}).`, 502);
  if (result.resultType === "input_required") throw new GmailMcpError("failed", `Google asks for a confirmation to run ${name}.`, 409);
  if (result.isError) throw new GmailMcpError("failed", said || `${name} failed.`, 502);
  if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
  try { return JSON.parse(textOfResult(result) || "{}"); } catch { return {}; }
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
    partId: str(a.partId) || String(texts.length + i), mimeType: str(a.mimeType) || "application/octet-stream", filename: str(a.filename) || "attachment", headers: [], body: { attachmentId: str(a.id), size: 0 },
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
 * content of an attachment, the history, the profile, a search narrowed by label ids) has no
 * tool on the server.
 */
export function canRead(op: string, p: Record<string, unknown>): boolean {
  if (!["labels", "messages", "message", "threads", "thread", "drafts", "draft"].includes(op)) return false;
  if ((op === "messages" || op === "threads") && p.labelIds !== undefined && p.labelIds !== null && String(p.labelIds) !== "") return false;
  if ((op === "message" || op === "thread" || op === "draft") && str(p.format) === "raw") return false;
  // The server gives the sender, the recipients, the subject and the date, and no other header:
  // a read that asks for one by name (Message-ID and References, to thread a reply) is not its to answer.
  const asked = Array.isArray(p.metadataHeaders) ? p.metadataHeaders.map(String) : str(p.metadataHeaders).split(",");
  if (asked.map((h) => h.trim().toLowerCase()).filter(Boolean).some((h) => !["from", "to", "cc", "bcc", "subject", "date"].includes(h))) return false;
  return true;
}

export async function readOp(token: string, op: string, p: Record<string, unknown>): Promise<any> {
  const dated = datesAsDays(str(p.q));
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
