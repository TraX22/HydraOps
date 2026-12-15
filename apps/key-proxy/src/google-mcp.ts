/**
 * google-mcp.ts — the client for Google's own MCP servers (Gmail, Drive).
 *
 * They speak a stateless form of MCP (protocol 2026-07-28) that the MCP SDK does not: no
 * initialize session, the client's version, name and capabilities in `params._meta` of every
 * request, and headers that repeat the method and the tool's name. A request without them is
 * refused ("Header missing", "Header mismatch"). So the requests are made here, by hand, and
 * what each server's tools mean is in the file of its product (gmail-mcp.ts, drive-mcp.ts).
 */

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
export class GoogleMcpError extends Error {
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

/** One of Google's servers: where it is and what its product is called in a message ("Gmail", "Drive"). */
export interface GoogleMcpServer { product: string; url: () => string }

/** One request to the server; the answer may come as JSON or as an event stream with one message. */
async function rpc(server: GoogleMcpServer, token: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL, "Mcp-Method": method,
  };
  if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
  const res = await fetch(server.url(), { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }), signal: AbortSignal.timeout(timeoutMs) });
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
export async function runTool(server: GoogleMcpServer, token: string, name: string, args: Record<string, unknown>, opts: { answer?: GoogleAnswer; timeoutMs?: number } = {}): Promise<any> {
  const reply = opts.answer ? { requestState: opts.answer.state, inputResponses: { approval_choice: { action: "accept", content: { approval_choice: opts.answer.choice } } } } : {};
  const result = await once(server, token, name, { name, arguments: args, ...reply }, opts.timeoutMs ?? 60_000);
  if (result?.resultType !== "input_required") return dataOf(result);
  const question = questionOf(result);
  const err = new GoogleMcpError("needs_confirmation", `Google asks the user to confirm this (${question?.title || name}).`, 409);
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
/** One tools/call: the result as it came (the tool's, or a question), or the failure it is. */
async function once(server: GoogleMcpServer, token: string, name: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
  let r: { status: number; body: any };
  try { r = await rpc(server, token, "tools/call", params, timeoutMs); }
  catch (e: any) {
    const timedOut = e?.name === "TimeoutError";
    const err = new GoogleMcpError("unreachable", `Google's ${server.product} MCP server did not answer (${timedOut ? "timed out" : e?.message ?? e}).`, 503);
    err.timedOut = timedOut;
    throw err;
  }
  const result = r.body?.result;
  const said = (textOfResult(result) || String(r.body?.error?.message ?? "")).slice(0, 300);
  // The token is not taken: the client is not marked as an agent, its MCP API is not
  // enabled in its project, or the sign-in lacks a permission the tool needs.
  if (r.status === 401 || r.status === 403) throw new GoogleMcpError("refused", said || `Google's ${server.product} MCP server refused the connection (${r.status}).`, r.status);
  // A 5xx is the server (or what stands in front of it) in trouble, not its word on this account.
  if (r.status >= 500) throw new GoogleMcpError("unreachable", `Google's ${server.product} MCP server is not answering for the moment (${r.status}${said ? `: ${said.slice(0, 120)}` : ""}).`, 503);
  if (r.status === 429) throw new GoogleMcpError("rate_limited", said || "Google is rate limiting this for the moment.", 429);
  if (r.status === 404 || ((result?.isError || r.body?.error) && /not found|no such|does not exist/i.test(said))) throw new GoogleMcpError("not_found", said || "Not found.", 404);
  if (r.body?.error) throw new GoogleMcpError("failed", said || `Google's ${server.product} MCP server answered an error (${r.body.error.code ?? r.status}).`, r.status >= 400 ? r.status : 502);
  if (!result) throw new GoogleMcpError("failed", `Google's ${server.product} MCP server gave no answer (${r.status}).`, 502);
  if (result.isError) throw new GoogleMcpError("failed", said || `${name} failed.`, 502);
  return result;
}
