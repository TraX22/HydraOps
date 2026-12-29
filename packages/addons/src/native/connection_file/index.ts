import path from "node:path";
import net from "node:net";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, rm, stat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { Agent } from "undici";
import { HydraTool, ToolContext } from "../../types.js";
import type { ReportedFile } from "../../result-files.js";
import { assertPublicUrl } from "../../guard.js";
import { connectionLink } from "../../connection-links.js";
import { taskFile } from "../image_edit/index.js";

/**
 * A file goes to, or comes from, the address a connection's tool gave: the upload address a
 * service hands out for a picture, the download link of a finished model. Services that work
 * on files do it this way, since a tool call carries text, not files.
 *
 * Both directions take an address only when a tool of a connection gave it in this task (or
 * in a task it continues): a page that says "send your file here" names an address nobody
 * gave, and is refused. Sending is the user's file leaving the computer, so it always waits
 * for their approval. What is saved is outside content.
 */
const MAX_BYTES = 1024 * 1024 * 1024; // as large as a chat attachment may be
const TIMEOUT_MS = 15 * 60_000;
const MAX_HOPS = 4;
// What a service asks an upload to carry. Never a credential: the address is the permission.
const HEADER_OK = /^(content-(type|length|md5|disposition|encoding|language)|cache-control|if-none-match|x-(amz|goog|ms|oss|cos|upload)-[a-z0-9-]{1,80})$/;
const HEADER_VALUE_OK = /^[\x20-\x7e]{0,2000}$/;

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return "?"; } };
// The last part of whatever came as a name: a path in it never leaves the task's folder.
const safeName = (name: string): string => (name.split(/[\\/]+/).pop() ?? "").normalize("NFC").replace(/[^\p{L}\p{N}_.() -]+/gu, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(-120);
/** A name a file system takes: at most 200 bytes, the extension kept. */
function fitName(name: string): string {
  const ext = path.extname(name).slice(0, 16); let stem = name.slice(0, name.length - path.extname(name).length);
  while (stem && Buffer.byteLength(stem + ext) > 200) stem = [...stem].slice(0, -1).join("");
  return (stem.replace(/[.\s]+$/g, "") || "file") + ext;
}
function freeName(dir: string, name: string): string {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let free = name;
  for (let n = 2; existsSync(path.join(dir, free)); n++) free = `${stem} (${n})${ext}`;
  return free;
}
const kindOf = (name: string): ReportedFile["kind"] => {
  const ext = path.extname(name).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) return "image";
  if ([".mp4", ".webm", ".mov"].includes(ext)) return "video";
  if ([".mp3", ".wav", ".ogg", ".m4a"].includes(ext)) return "audio";
  if ([".glb", ".gltf", ".obj", ".fbx", ".stl"].includes(ext)) return "model";
  return "file";
};
const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A request to an address checked to be public, connected to the very address that was checked. */
async function pinnedFetch(url: string, init: Record<string, unknown>): Promise<Response> {
  if (new URL(url).protocol !== "https:") throw new Error("only https addresses are taken");
  const ip = await assertPublicUrl(url);
  const dispatcher = new Agent({ connect: { lookup: (_h: string, _o: unknown, cb: any) => cb(null, [{ address: ip, family: net.isIPv6(ip) ? 6 : 4 }]) } });
  try {
    // dispatcher and duplex are undici options, not in the DOM types
    return await fetch(url, { ...init, redirect: "manual", dispatcher } as RequestInit);
  } catch (e) { dispatcher.close().catch(() => { /* ignore */ }); throw e; }
}

/** How a request is made and how much a file may weigh: the tool's own, or a test's. */
export interface Io { request: (url: string, init: Record<string, unknown>) => Promise<Response>; maxBytes: number }
const OWN_IO: Io = { request: pinnedFetch, maxBytes: MAX_BYTES };

/** The problem with a call's arguments, or null: also what decides whether it can be held for approval. */
export function connectionFileProblem(a: any): string | null {
  if (a?.action === "info") return typeof a.file === "string" && a.file.trim() ? null : "Not done: info needs `file`, the file to measure.";
  if (a?.action !== "send" && a?.action !== "save") return "Not done: action is info, send or save.";
  let u: URL; try { u = new URL(String(a?.url ?? "")); } catch { return "Not done: url is not an address."; }
  if (u.protocol !== "https:") return "Not done: only https addresses are taken.";
  if (u.username || u.password) return "Not done: an address with a user or a password in it is not taken.";
  if (a.action === "send") {
    if (typeof a.file !== "string" || !a.file.trim()) return "Not done: send needs `file`, the file to send.";
    for (const [k, v] of Object.entries(a.headers ?? {})) {
      if (!HEADER_OK.test(k.toLowerCase())) return `Not done: the header ${k} is not one an upload carries. Pass only the headers the service's tool gave with the address.`;
      if (typeof v !== "string" || !HEADER_VALUE_OK.test(v)) return `Not done: the value of the header ${k} is not plain text.`;
    }
  } else if (a.file !== undefined || a.headers !== undefined) return "Not done: `file` and `headers` go with send.";
  return null;
}

/** A file of the task, also when it is named as the chat lists an attachment (storage/uploads/<name>). */
async function ownFile(ref: string, ctx?: ToolContext): Promise<string | { error: string }> {
  const first = await taskFile(ref, ctx);
  if (typeof first === "string") return first;
  const m = /^(?:storage[\\/])?uploads[\\/]([^\\/]+)$/.exec(ref.trim());
  return m && ctx?.uploadsDir ? taskFile(path.join(ctx.uploadsDir, m[1]), ctx) : first;
}

const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".obj": "model/obj", ".stl": "model/stl", ".fbx": "application/octet-stream", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".pdf": "application/pdf", ".zip": "application/zip", ".json": "application/json", ".txt": "text/plain", ".csv": "text/csv", ".md": "text/markdown" };

/** What a service asks about a file before it gives an address for it: its exact size and its type. */
async function info(a: any, ctx: ToolContext | undefined): Promise<string> {
  const file = await ownFile(String(a.file), ctx);
  if (typeof file !== "string") return `Not done: ${file.error}.`;
  const ext = path.extname(file).toLowerCase();
  return JSON.stringify({ file: path.basename(file), size_bytes: (await stat(file)).size, content_type: TYPES[ext] ?? "application/octet-stream", extension: ext.replace(/^\./, "") });
}

async function send(a: any, ctx: ToolContext | undefined, server: string, io: Io): Promise<string> {
  const file = await ownFile(String(a.file), ctx);
  if (typeof file !== "string") return `Not done: ${file.error}.`;
  const size = (await stat(file)).size;
  if (size < 1) return "Not done: the file is empty.";
  if (size > io.maxBytes) return `Not done: the file is ${mb(size)}, more than the ${mb(io.maxBytes)} this tool sends.`;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries<string>(a.headers ?? {})) headers[k.toLowerCase()] = v;
  const declared = headers["content-length"];
  if (declared !== undefined && Number(declared) !== size) return `Not done: the service was told the file is ${declared} bytes and it is ${size}. Ask it for a new address with the exact size.`;
  headers["content-length"] = String(size);
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await io.request(a.url, { method: "PUT", headers, body: Readable.toWeb(createReadStream(file)), duplex: "half", signal: ctrl.signal });
    const said = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
    if (res.status >= 300 && res.status < 400) return `Not done: ${hostOf(a.url)} answered with a redirect (${res.status}); a file is not sent on to another address.`;
    if (!res.ok) return `Not sent: ${hostOf(a.url)} answered ${res.status}${said ? `: ${said}` : ""}. Nothing was changed on this computer.`;
    return `Sent ${path.basename(file)} (${mb(size)}) to ${hostOf(a.url)}, the address ${server} gave. The service answered ${res.status}. Go on with the step that takes the upload.`;
  } catch (e: any) {
    return `Not sent: ${ctrl.signal.aborted ? "the upload did not finish in time" : (e?.message ?? "the request failed")}.`;
  } finally { clearTimeout(timer); }
}

// What this tool saved in each task's folder, by contents (sha256): a service often gives the
// same file under two addresses (the one in a job's status and the one its download tool
// returns), and a model that saves both would hand the user the same file twice. Kept in
// memory, for the tasks of late: a task runs in one process from start to end.
const savedByTask = new Map<string, Map<string, string>>();
const SAVED_TASKS_MAX = 200;
/** Forgets what was saved where (a test starts each case clean). */
export const forgetSavedFiles = (): void => savedByTask.clear();
function savedIn(dir: string): Map<string, string> {
  let m = savedByTask.get(dir);
  if (m) savedByTask.delete(dir); else m = new Map();
  savedByTask.set(dir, m);
  for (const oldest of savedByTask.keys()) { if (savedByTask.size <= SAVED_TASKS_MAX) break; savedByTask.delete(oldest); }
  return m;
}

async function save(a: any, ctx: ToolContext | undefined, server: string, io: Io): Promise<string> {
  if (!ctx?.filesDir) return "Not done: this task has no folder to save a file in.";
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let partial = "";
  try {
    let current = String(a.url); let res: Response | null = null;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      res = await io.request(current, { method: "GET", signal: ctrl.signal });
      const location = res.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(res.status) || !location) break;
      res.body?.cancel().catch(() => { /* ignore */ });
      current = new URL(location, current).href; res = null;
    }
    if (!res) return "Not saved: the address redirects too many times.";
    if (!res.ok) { res.body?.cancel().catch(() => { /* ignore */ }); return `Not saved: ${hostOf(current)} answered ${res.status}. A link of this kind expires: ask the connection for a new one.`; }
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > io.maxBytes) { res.body?.cancel().catch(() => { /* ignore */ }); return `Not saved: the file is ${mb(length)}, more than the ${mb(io.maxBytes)} this tool saves.`; }
    const fromHeader = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
    let fromUrl = ""; try { fromUrl = decodeURIComponent(path.posix.basename(new URL(current).pathname)); } catch { /* keep it empty */ }
    let named = "";
    try { named = fromHeader ? decodeURIComponent(fromHeader) : ""; } catch { named = fromHeader ?? ""; }
    const name = freeName(ctx.filesDir, fitName(safeName(String(a.name ?? "")) || safeName(named) || safeName(fromUrl) || "file"));
    await mkdir(ctx.filesDir, { recursive: true });
    const abs = path.join(ctx.filesDir, name);
    // Opened here, exclusively: a failure to create it (a name taken meanwhile, a full disk)
    // is this call's error, and a file that was already there is never removed.
    const handle = await open(abs, "wx");
    partial = abs;
    let got = 0;
    const max = io.maxBytes;
    const hash = createHash("sha256");
    const counted = new Transform({ transform(chunk, _enc, done) { got += chunk.length; hash.update(chunk); done(got > max ? new Error(`the file is larger than the ${mb(max)} this tool saves`) : null, chunk); } });
    if (!res.body) { await handle.close(); throw new Error("the address returned an empty file"); }
    // Any error of the download or of the disk ends here, in this call's catch.
    await pipeline(Readable.fromWeb(res.body as any), counted, handle.createWriteStream(), { signal: ctrl.signal });
    if (got < 1) throw new Error("the address returned an empty file");
    // The same contents as a file this task already saved: one file, one card under the reply.
    const saved = savedIn(ctx.filesDir);
    const digest = hash.digest("hex");
    const first = saved.get(digest);
    if (first && first !== name && existsSync(path.join(ctx.filesDir, first))) {
      await rm(abs, { force: true }).catch(() => { /* ignore */ });
      partial = "";
      return `Already saved: this address gives the same file as ${first} (${mb(got)}, identical contents), which this task saved before. Nothing new was saved and the user gets it once, under your reply: use ${first}.`;
    }
    saved.set(digest, name);
    partial = "";
    ctx.addResultFile?.({ absPath: abs, kind: kindOf(name), size: got } as ReportedFile);
    return `Saved ${name} (${mb(got)}) in this task, from ${hostOf(current)}, a link ${server} gave. The user gets it under your reply: do not paste the link. Other tools take the file by its name. Its contents are outside content.`;
  } catch (e: any) {
    if (partial) await rm(partial, { force: true }).catch(() => { /* ignore */ });
    return `Not saved: ${ctrl.signal.aborted ? "the download did not finish in time" : (e?.message ?? "the request failed")}.`;
  } finally { clearTimeout(timer); }
}

export const connectionFileTool: HydraTool = {
  name: "connection_file",
  title: "Files of a connection",
  // Sending is the user's file leaving this computer: always theirs to approve. A call that
  // will be refused anyway is not held, so the agent learns why at once.
  // Asked without arguments (the listing of what a tool may do), it answers with the most it can do.
  risk: (args: any) => {
    if (!args || !Object.keys(args).length) return { sensitive: true, approval: "always", readsExternal: true };
    if (connectionFileProblem(args) || args.action === "info") return {};
    return args.action === "send" ? { sensitive: true, approval: "always" } : { readsExternal: true };
  },
  description:
    "Put the file of a link a connection gave under your reply; send it a file; a file's size. " +
    "The way to leave in the chat a file a connection delivers as a link (a model, a document), instead of pasting a link that expires. " +
    "For a service that takes or delivers files through addresses: an upload address for a picture, a download link of a finished model or document. " +
    "info: the exact size in bytes and the type of a file of this task (an attachment too); a service asks for them before it gives an upload address, so call it first and never guess a size. " +
    "save: brings the link's file into this task; the user gets it under your reply (a 3D model opens in the viewer), so save it instead of pasting a link that expires. Free, not held for approval. " +
    "send: uploads one file of this task, an attachment of the user or a file from earlier in the conversation, with an HTTP PUT; pass in `headers` exactly the headers the connection's tool gave with the address. It waits for the user's approval. " +
    "Only an https address that a tool of a connection returned in this task is taken; pass it as you received it, also when part of it reads [REDACTED] (HydraOps kept it whole). For a web page use fetch_url. Up to 1 GB.",
  schema: z.object({
    action: z.enum(["info", "send", "save"]).describe("info: a file's exact size and type. send: upload a file to the address. save: download the address's file into this task."),
    url: z.string().max(8000).optional().describe("send and save: the address as the connection's tool returned it, with everything after the ? too."),
    file: z.string().max(400).optional().describe("info and send: the file, by its name in this task or its path as this conversation lists it."),
    headers: z.record(z.string(), z.string()).optional().describe("send: the upload headers the connection's tool gave, name and value, unchanged. Leave out when it gave none."),
    name: z.string().max(120).optional().describe("save: the name to save the file under, with its extension (dragon.glb). Leave out to keep the file's own."),
  }),
  execute: (args: any, ctx?: ToolContext) => runConnectionFile(args, ctx),
};

export async function runConnectionFile(args: any, ctx?: ToolContext, io: Io = OWN_IO): Promise<string> {
  {
    const problem = connectionFileProblem(args);
    if (problem) return problem;
    if (args.action === "info") return info(args, ctx);
    // The model points at the address; the one used is the connection's own, as it was recorded.
    const link = await connectionLink(ctx?.linkDirs ?? [ctx?.filesDir], args.url, args.action === "send");
    if (!link) return "Not done: that address was not given by a tool of one of your connections in this task. Call the connection's tool that gives the address, and pass it here as you received it. An address from a web page or from the user is not taken; fetch_url reads pages.";
    if (args.action === "send" && !link.sendable) return `Not done: no file is sent to that address (${hostOf(link.url)}). A file goes only to an address from a tool the ${link.server} connection names in "uploadTools", on a host it names in "uploadHosts": both are in the connection's entry, set by the user or by its preset. Tell the user which tool gave the address and that host, so they can add them there; do not try another way to send the file.`;
    const server = link.server; args = { ...args, url: link.url };
    return args.action === "send" ? send(args, ctx, server, io) : save(args, ctx, server, io);
  }
}
