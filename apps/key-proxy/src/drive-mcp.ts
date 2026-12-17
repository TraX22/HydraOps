/**
 * drive-mcp.ts — Google Drive through Google's own MCP server, the road Google's terms ask of
 * a tool driven by an AI agent. There is no other one here: what the server does not do,
 * HydraOps does not do in Drive. A file too large for a request to it goes through the same
 * server with Google's own gwscli, when the user has installed it (gwscli.ts).
 *
 * A closed table of operations: the ones that read (search, info, people, read, download) and
 * the ones that write (create, rename, move, replace, trash). What the caller gives is checked
 * and the server's query is built here, so the text an agent searches for is always a quoted
 * value and never a piece of the query. Sharing a file and deleting one for good are not in it.
 * What is inside a Google sheet or document is drive-edit.ts's.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { resultsDir, storageDir, uploadsDir } from "@hydraops/config";
import { GoogleMcpError, runTool, type GoogleAnswer, type GoogleMcpServer } from "./google-mcp.js";
import { DriveParamError, downloadLarge, uploadLarge, whyNotLarge } from "./gwscli.js";

const SERVER: GoogleMcpServer = { product: "Drive", url: () => (process.env.GOOGLE_DRIVE_MCP_BASE || "https://drivemcp.googleapis.com/mcp/v1").replace(/\/$/, "") };

/** The server gives a file's content up to this size (measured: its own error names 10 MB). */
export const DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024;
/** And takes one up to this size: it goes in base64 inside the request, which it refuses (413) from some 7.4 MB on. */
export const UPLOAD_MAX_BYTES = 7 * 1024 * 1024;
const PAGE_MAX = 50;
const ID_RE = /^[A-Za-z0-9_-]{5,200}$/;

export { DriveParamError };
/** What a long transfer answers to: the user's answer to a question of Google's, and the signal that stops it. */
export interface Run { answer?: GoogleAnswer; signal?: AbortSignal }

/** A file or a folder, as the rest of HydraOps sees it. */
export interface DriveFile {
  id: string; name: string; type: string; folder: boolean;
  size?: number; created?: string; modified?: string; owner?: string; parent?: string; link?: string; trashed?: boolean;
}

export const str = (v: unknown): string => (typeof v === "string" ? v : "");
const FOLDER = "application/vnd.google-apps.folder";
const DOCUMENT = "application/vnd.google-apps.document";
const SHORTCUT = "application/vnd.google-apps.shortcut";
/** The link a person opens. The one the server gives carries the number of the Google account that asked: it goes. */
function cleanLink(raw: unknown): string | undefined {
  try {
    const u = new URL(str(raw));
    if (u.protocol !== "https:" || !/(^|\.)google\.com$/.test(u.hostname)) return undefined;
    u.searchParams.delete("ouid"); u.searchParams.delete("usp"); u.searchParams.delete("rtpof"); u.searchParams.delete("sd");
    return u.toString();
  } catch { return undefined; }
}
export function toFile(f: any): DriveFile {
  const size = Number(f?.fileSize);
  const type = str(f?.mimeType) || "application/octet-stream";
  return {
    id: str(f?.id), name: str(f?.title) || "(untitled)", type, folder: type === FOLDER,
    // Google's own documents report a size that is not that of any file one could save.
    ...(Number.isFinite(size) && size >= 0 && f?.fileSize !== undefined && !type.startsWith("application/vnd.google-apps.") ? { size } : {}),
    ...(str(f?.createdTime) ? { created: str(f.createdTime) } : {}), ...(str(f?.modifiedTime) ? { modified: str(f.modifiedTime) } : {}),
    ...(str(f?.owner) ? { owner: str(f.owner) } : {}), ...(str(f?.parentId) ? { parent: str(f.parentId) } : {}),
    ...(cleanLink(f?.viewUrl) ? { link: cleanLink(f.viewUrl) } : {}), ...(f?.trashed === true ? { trashed: true } : {}),
  };
}

/** A value inside the query: in single quotes, with what could close them escaped. */
const quoted = (v: string): string => `'${v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
/** The kinds of file a search can ask for, as the server's query names them. */
export const FILE_KINDS: Record<string, string> = {
  folder: `mimeType = '${FOLDER}'`,
  document: "(mimeType = 'application/vnd.google-apps.document' or mimeType contains 'wordprocessingml' or mimeType = 'application/msword')",
  spreadsheet: "(mimeType = 'application/vnd.google-apps.spreadsheet' or mimeType contains 'spreadsheetml' or mimeType = 'application/vnd.ms-excel' or mimeType = 'text/csv')",
  presentation: "(mimeType = 'application/vnd.google-apps.presentation' or mimeType contains 'presentationml' or mimeType = 'application/vnd.ms-powerpoint')",
  pdf: "mimeType = 'application/pdf'",
  image: "mimeType contains 'image/'",
  video: "mimeType contains 'video/'",
  audio: "mimeType contains 'audio/'",
  text: "mimeType contains 'text/'",
};
export function fileId(v: unknown, what = "file"): string {
  const id = str(v).trim();
  if (!ID_RE.test(id)) throw new DriveParamError("bad_id", `"${id.slice(0, 40)}" is not a Drive ${what} id.`);
  return id;
}
function day(v: unknown): string {
  const d = new Date(str(v).trim());
  if (!/^\d{4}-\d{2}-\d{2}/.test(str(v).trim()) || Number.isNaN(d.getTime())) throw new DriveParamError("bad_date", `"${str(v).slice(0, 40)}" is not a date (YYYY-MM-DD).`);
  return d.toISOString();
}
/** The server's query for a search: every condition joined with "and", every value quoted. */
export function searchQuery(p: Record<string, unknown>): string {
  const parts: string[] = [];
  const text = str(p.text).trim().slice(0, 300), name = str(p.name).trim().slice(0, 300);
  if (text) parts.push(`(title contains ${quoted(text)} or fullText contains ${quoted(text)})`);
  if (name) parts.push(`title contains ${quoted(name)}`);
  if (p.folder !== undefined && p.folder !== "") {
    const folder = str(p.folder).trim() === "root" ? "root" : fileId(p.folder, "folder");
    parts.push(p.nested === true ? `${quoted(folder)} in ancestors` : `parentId = ${quoted(folder)}`);
  }
  if (p.kind !== undefined && p.kind !== "") {
    const kind = Object.prototype.hasOwnProperty.call(FILE_KINDS, str(p.kind)) ? FILE_KINDS[str(p.kind)] : undefined;
    if (!kind) throw new DriveParamError("bad_kind", `"${str(p.kind).slice(0, 40)}" is not a kind of file; use ${Object.keys(FILE_KINDS).join(", ")}.`);
    parts.push(kind);
  }
  if (p.after) parts.push(`modifiedTime >= ${quoted(day(p.after))}`);
  if (p.before) parts.push(`modifiedTime < ${quoted(day(p.before))}`);
  if (p.shared === true) parts.push("sharedWithMe = true");
  if (p.starred === true) parts.push("starred = true");
  parts.push("trashed = false");
  return parts.join(" and ");
}

export const READ_OPS = ["search", "info", "people", "read", "download"] as const;
export const WRITE_OPS = ["create", "rename", "move", "replace", "trash"] as const;
export type DriveReadOp = (typeof READ_OPS)[number];
export type DriveWriteOp = (typeof WRITE_OPS)[number];
export const isReadOp = (v: unknown): v is DriveReadOp => READ_OPS.includes(v as DriveReadOp);
export const isWriteOp = (v: unknown): v is DriveWriteOp => WRITE_OPS.includes(v as DriveWriteOp);

/** Files that are text as they are. */
const PLAIN = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|x-ndjson)\b)/;
/** The form a Google document is saved in: the Office file that keeps the most of it. */
const EXPORTS: Record<string, { mime: string; ext: string }> = {
  "application/vnd.google-apps.document": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: ".docx" },
  "application/vnd.google-apps.spreadsheet": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: ".xlsx" },
  "application/vnd.google-apps.presentation": { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: ".pptx" },
  "application/vnd.google-apps.drawing": { mime: "image/png", ext: ".png" },
};
const AS: Record<string, { mime: string; ext: string }> = { pdf: { mime: "application/pdf", ext: ".pdf" }, text: { mime: "text/plain", ext: ".txt" }, csv: { mime: "text/csv", ext: ".csv" } };

const call = (token: string, name: string, args: Record<string, unknown>, timeoutMs?: number, answer?: GoogleAnswer) => runTool(SERVER, token, name, args, { timeoutMs, answer });
export const info = async (token: string, id: string): Promise<DriveFile> => toFile(await call(token, "get_file_metadata", { fileId: id, excludeContentSnippets: true }));

/** Whether the server takes this account's token at all: one small search, its answer not used. */
export async function probe(token: string): Promise<void> { await call(token, "list_recent_files", { pageSize: 1, excludeContentSnippets: true }, 30_000); }

/**
 * Who sees a file or folder besides the account itself, as words for a person; null when Google
 * does not say (someone else's folder may not show its list to those it was shared with).
 */
export async function othersWith(token: string, id: string, me: string): Promise<string[] | null> {
  if (id === "root") return []; // My Drive itself cannot be shared
  let list: any[];
  try {
    const out = await call(token, "get_file_permissions", { fileId: id });
    if (!Array.isArray(out?.permissions) || !out.permissions.length) return null; // a file always has its owner
    list = out.permissions;
  } catch (e) { if (e instanceof GoogleMcpError && e.kind === "failed") return null; throw e; }
  const who = list.filter((x) => str(x?.emailAddress).toLowerCase() !== me.toLowerCase() || !me).map((x) => {
    if (x?.type === "anyone") return "anyone with the link";
    if (x?.type === "domain") return `everyone at ${str(x.displayName) || "a domain"}`;
    return str(x?.emailAddress) || str(x?.displayName) || "someone else";
  });
  // The widest first: whoever shows only some of them shows these.
  const width = (w: string) => (w === "anyone with the link" ? 0 : w.startsWith("everyone at ") ? 1 : 2);
  return [...new Set(who)].sort((a, b) => width(a) - width(b));
}

export async function readOp(token: string, op: DriveReadOp, p: Record<string, unknown>, me = "", signal?: AbortSignal): Promise<any> {
  if (op === "search") {
    const n = Math.round(Number(p.limit));
    const text = str(p.text).trim() || str(p.name).trim();
    const out = await call(token, "search_files", {
      query: searchQuery(p), pageSize: Number.isFinite(n) && n > 0 ? Math.min(PAGE_MAX, n) : 20, excludeContentSnippets: true,
      // With words to look for, Google's order is by relevance; without them, the latest first.
      ...(text ? {} : { orderBy: "modifiedTime desc" }), ...(str(p.page) ? { pageToken: str(p.page).slice(0, 4000) } : {}),
    });
    const files = (Array.isArray(out?.files) ? out.files : []).map(toFile).filter((f: DriveFile) => f.id);
    return { files, ...(str(out?.nextPageToken) ? { next: str(out.nextPageToken) } : {}) };
  }
  const id = fileId(p.id);
  if (op === "info") return { file: await info(token, id) };
  if (op === "people") { const others = await othersWith(token, id, me); return others ? { others } : {}; }
  const file = await info(token, id);
  if (file.folder) throw new DriveParamError("is_folder", `"${file.name}" is a folder: search with folder="${id}" lists what is in it.`);
  if (file.type === SHORTCUT) throw new DriveParamError("is_shortcut", `"${file.name}" is a shortcut to another file: search for the file it points to.`);
  if (op === "read") {
    const downloaded = async () => { const d = await call(token, "download_file_content", { fileId: id }, 90_000); return PLAIN.test(str(d?.mimeType)) ? Buffer.from(str(d?.content), "base64").toString("utf-8").replace(/^\uFEFF/, "") : ""; };
    // A text file as it is: read_file_content escapes a .md's marks, and gives nothing for a very short one.
    if (PLAIN.test(file.type) && (file.size ?? 0) <= DOWNLOAD_MAX_BYTES) return { file, text: await downloaded() };
    // A Google document as Markdown: read_file_content breaks an emoji and cuts as many letters
    // off the end. Its pictures come inside the text, as data nobody reads: they go.
    if (file.type === DOCUMENT) {
      try {
        const d = await call(token, "download_file_content", { fileId: id, exportMimeType: "text/markdown" }, 90_000);
        const text = Buffer.from(str(d?.content), "base64").toString("utf-8").replace(/^\uFEFF/, "").replace(/<?data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*>?/gi, "(image)");
        if (text.trim()) return { file, text };
      } catch (e) { if (!(e instanceof GoogleMcpError) || e.kind !== "failed") throw e; } // too large to export: the other way
    }
    let text = str((await call(token, "read_file_content", { fileId: id }, 90_000))?.fileContent);
    // The server sometimes names a Google document and gives no text of it, and gives it when downloaded.
    if (!text.trim() && file.type.startsWith("application/vnd.google-apps.")) {
      try { text = await downloaded(); }
      catch (e) { if (!(e instanceof GoogleMcpError) || e.kind !== "failed") throw e; } // a kind with no text form
    }
    return { file, text };
  }
  // download
  const native = file.type.startsWith("application/vnd.google-apps.");
  const wanted = str(p.as);
  if (wanted && !native) throw new DriveParamError("bad_format", `"${file.name}" is not a Google document: it is saved as it is, without \`as\`.`);
  if (wanted && !AS[wanted]) throw new DriveParamError("bad_format", `A Google document is saved as ${Object.keys(AS).join(", ")}, or in its Office form when \`as\` is not given.`);
  if (file.size !== undefined && file.size > DOWNLOAD_MAX_BYTES) {
    const why = await whyNotLarge("down", file.name, file.size, DOWNLOAD_MAX_BYTES);
    const inBrowser = `The user downloads it in the browser${file.link ? `: ${file.link}` : "."}`;
    if (why) throw new DriveParamError(why.code, `${why.message} ${why.code === "needs_gwscli" ? `Or: ${inBrowser[0].toLowerCase()}${inBrowser.slice(1)}` : inBrowser}`);
    const saved = await downloadLarge(token, id, file.size, await taskFolder(p.into), { signal }).catch((e) => {
      throw e instanceof DriveParamError && e.code === "download_too_slow" ? new DriveParamError(e.code, `${e.message} ${inBrowser}`) : e;
    });
    return { file, saved: path.basename(saved), type: file.type };
  }
  const form = native ? (wanted ? AS[wanted] : EXPORTS[file.type]) : undefined;
  if (native && !form) throw new DriveParamError("bad_format", `"${file.name}" (${file.type}) has no form that can be saved. The user opens it in Drive${file.link ? `: ${file.link}` : "."}`);
  const out = await call(token, "download_file_content", { fileId: id, ...(form ? { exportMimeType: form.mime } : {}) }, 110_000);
  if (typeof out?.content !== "string") throw new GoogleMcpError("failed", `Google's Drive MCP server gave no content for "${file.name}".`, 502);
  const name = form && !file.name.toLowerCase().endsWith(form.ext) ? `${file.name}${form.ext}` : file.name;
  return { file: { ...file, name }, content: out.content, type: str(out.mimeType) || form?.mime || file.type };
}

/** The folder of a task ("results/<task>", as the API names it), where a large file is left for the tool that asked. */
async function taskFolder(v: unknown): Promise<string> {
  const real = /^results\/[A-Za-z0-9_-]{1,64}$/.test(str(v)) ? await realpath(path.join(storageDir, str(v))).catch(() => "") : "";
  const root = await realpath(resultsDir).catch(() => "");
  if (!real || !root || !real.startsWith(root + path.sep)) throw new DriveParamError("no_folder", "This task has no folder to save the file into.");
  return real;
}

// ─── Writing ────────────────────────────────────────────────────────────────

/** The type a file is uploaded as, by its extension; what is not here goes as plain bytes. */
const TYPE_BY_EXT: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".html": "text/html", ".json": "application/json", ".xml": "application/xml", ".yaml": "application/yaml", ".yml": "application/yaml",
  ".pdf": "application/pdf", ".zip": "application/zip",
  ".docx": EXPORTS["application/vnd.google-apps.document"].mime, ".xlsx": EXPORTS["application/vnd.google-apps.spreadsheet"].mime, ".pptx": EXPORTS["application/vnd.google-apps.presentation"].mime,
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".stl": "model/stl", ".obj": "model/obj",
};
const extOf = (name: string): string => path.extname(name).toLowerCase();
const typeOf = (name: string): string => TYPE_BY_EXT[extOf(name)] ?? "application/octet-stream";

function titleOf(v: unknown): string {
  const name = str(v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);
  if (!name) throw new DriveParamError("bad_name", "A name is needed.");
  return name;
}
/**
 * A file of HydraOps to upload, by its path inside the storage folder as the API resolved it
 * ("uploads/<name>", "results/<task>/<name>"). Read here only from those two folders, whatever
 * the path says or links to. `unchangedSince`: for a call the user approved, the moment it was
 * proposed; a file written over since then is not the one they saw. One too large for a request
 * is not read here: it comes back as `large`, for gwscli.
 */
interface Source { name: string; bytes?: Buffer; large?: { path: string; size: number; unchanged: () => Promise<void> } }
async function sourceFile(v: unknown, unchangedSince?: unknown): Promise<Source> {
  const rel = str(v).replace(/\\/g, "/");
  const name = path.posix.basename(rel).replace(/^\d{13}-/, ""); // the upload time the chat puts before an attachment's name
  const real = rel ? await realpath(path.join(storageDir, rel)).catch(() => "") : "";
  const roots = await Promise.all([uploadsDir, resultsDir].map((d) => realpath(d).catch(() => "")));
  const st = real && roots.some((r) => r && real.startsWith(r + path.sep)) ? await stat(real).catch(() => null) : null;
  if (!st?.isFile()) throw new DriveParamError("no_such_file", `"${name.slice(0, 80)}" is not a file of this task or one attached in HydraOps.`);
  const unchanged = async () => {
    const after = await stat(real);
    if (typeof unchangedSince === "number" && Math.max(after.mtimeMs, after.ctimeMs) > unchangedSince) throw new DriveParamError("file_changed", `"${name}" changed after this was proposed to the user, so it is not what they approved. Propose it again.`);
  };
  if (st.size > UPLOAD_MAX_BYTES) {
    const why = await whyNotLarge("up", name, st.size, UPLOAD_MAX_BYTES);
    if (why) throw why;
    await unchanged();
    return { name, large: { path: real, size: st.size, unchanged } };
  }
  const bytes = await readFile(real);
  await unchanged();
  return { name, bytes };
}
const asText = (v: unknown): string => {
  const text = str(v);
  if (Buffer.byteLength(text, "utf-8") > UPLOAD_MAX_BYTES) throw new DriveParamError("too_large", `The text is over ${UPLOAD_MAX_BYTES / 1024 / 1024} MB.`);
  return text;
};

/** The folder something goes into, checked: that it is one, and not in the bin. */
async function folderFor(token: string, v: unknown): Promise<{ id: string; name: string }> {
  if (str(v).trim() === "root") return { id: "root", name: "My Drive" };
  const folder = await info(token, fileId(v, "folder"));
  if (!folder.folder) throw new DriveParamError("not_a_folder", `"${folder.name}" is not a folder.`);
  if (folder.trashed) throw new DriveParamError("in_the_bin", `The folder "${folder.name}" is in the bin.`);
  return { id: folder.id, name: folder.name };
}

/**
 * A new folder, document, sheet, text file or uploaded file. It asks for nobody's approval
 * because a new file is the user's alone. In a folder other people see it would be theirs too,
 * so there it is made only with `shared`, which the API passes for a call the user approved.
 */
async function create(token: string, p: Record<string, unknown>, me: string, { answer, signal }: Run): Promise<any> {
  const kind = str(p.kind);
  const args: Record<string, unknown> = {};
  let large: Source["large"];
  if (kind === "folder") Object.assign(args, { title: titleOf(p.name), contentMimeType: FOLDER });
  else if (kind === "document" || kind === "sheet") {
    const text = asText(p.text);
    const [empty, from] = kind === "document" ? ["application/vnd.google-apps.document", "text/markdown"] : ["application/vnd.google-apps.spreadsheet", "text/csv"];
    Object.assign(args, { title: titleOf(p.name), ...(text.trim() ? { textContent: text, contentMimeType: from } : { contentMimeType: empty }) });
  } else if (kind === "text") {
    const given = titleOf(p.name), name = extOf(given) ? given : `${given}.txt`, type = typeOf(name);
    if (!asText(p.text)) throw new DriveParamError("bad_text", "A text file needs its `text`.");
    if (!PLAIN.test(type)) throw new DriveParamError("bad_name", `"${name}" is not the name of a text file (.txt, .md, .csv, .json, .html…).`);
    Object.assign(args, { title: name, textContent: str(p.text), contentMimeType: type, disableConversionToGoogleType: true });
  } else if (kind === "file") {
    const src = await sourceFile(p.source, p.unchangedSince);
    const given = str(p.name).trim() ? titleOf(p.name) : src.name, ext = extOf(src.name);
    const name = ext && extOf(given) !== ext ? `${given}${ext}` : given;
    large = src.large;
    Object.assign(args, { title: name, ...(src.bytes ? { base64Content: src.bytes.toString("base64") } : {}), contentMimeType: typeOf(name), disableConversionToGoogleType: true });
  } else throw new DriveParamError("bad_kind", `"${kind.slice(0, 40)}" is not something to create; use folder, document, sheet, text or file.`);

  let folder: { id: string; name: string } | undefined;
  if (str(p.folder).trim()) {
    folder = await folderFor(token, p.folder);
    if (p.shared !== true) {
      const others = await othersWith(token, folder.id, me);
      if (!others || others.length) {
        throw new DriveParamError("shared_folder", `The folder "${folder.name}" is ${others ? `shared with ${others.slice(0, 10).join(", ")}${others.length > 10 ? ` and ${others.length - 10} more` : ""}` : "one whose list of people Google does not show"}: what is put there is seen by others too, so it waits for the user's approval. Call drive_create again with the same arguments and \`shared: true\`, or leave \`folder\` out to create it in My Drive, where only the user sees it.`);
      }
    }
    args.parentId = folder.id;
  }
  const made = toFile(large ? await uploadLarge(token, "create_file", large, args as Record<string, string | true>, { answer, signal }) : await call(token, "create_file", args, 180_000, answer));
  if (!made.id) throw new GoogleMcpError("failed", "Google's Drive MCP server did not say what it created.", 502);
  return { file: made, ...(folder ? { folder } : {}) };
}

const MOVE_TO_ROOT = "An account that reaches only HydraOps' files cannot move one to the top of My Drive; it can move it to a folder HydraOps created.";
export async function writeOp(token: string, op: DriveWriteOp, p: Record<string, unknown>, me: string, answer?: GoogleAnswer, signal?: AbortSignal): Promise<any> {
  if (op === "create") return create(token, p, me, { answer, signal });
  const id = fileId(p.id);
  if (op === "trash") { await call(token, "trash_file", { fileId: id }, 60_000, answer); return { id }; }
  if (op === "rename") { await call(token, "update_file", { fileId: id, title: titleOf(p.name) }, 60_000, answer); return { id }; }
  if (op === "move") {
    const folder = await folderFor(token, p.folder);
    if (folder.id === id) throw new DriveParamError("bad_folder", "A folder cannot be moved into itself.");
    try { await call(token, "update_file", { fileId: id, parentId: folder.id }, 60_000, answer); }
    catch (e) {
      if (folder.id !== "root" || !(e instanceof GoogleMcpError) || (e.kind !== "not_found" && !/entity (was )?not found/i.test(e.message))) throw e;
      // My Drive is not one of the files HydraOps created, so at that level Google does not find it as a place to move to.
      await info(token, id); // unless it is the file that is not there
      throw new DriveParamError("root_out_of_reach", MOVE_TO_ROOT);
    }
    return { id, folder };
  }
  // replace: a new version of a file that is not a Google document. Drive keeps the one before it.
  const file = await info(token, id);
  if (file.folder || file.type.startsWith("application/vnd.google-apps.")) throw new DriveParamError("is_native", `"${file.name}" is a ${file.folder ? "folder" : "Google document, sheet or slides"}: only a file that was uploaded (a PDF, an image, a .docx, a text file) can be replaced by another version.`);
  let content: Record<string, unknown>;
  if (str(p.source)) {
    const src = await sourceFile(p.source, p.unchangedSince);
    if (extOf(file.name) && extOf(src.name) !== extOf(file.name)) throw new DriveParamError("other_kind", `"${src.name}" is not the same kind of file as "${file.name}": upload it as a new file instead.`);
    if (src.large) { await uploadLarge(token, "upload_file_revision", src.large, { fileId: id, contentMimeType: file.type }, { answer, signal }); return { id }; }
    content = { base64Content: src.bytes!.toString("base64"), contentMimeType: file.type };
  } else {
    if (!PLAIN.test(file.type)) throw new DriveParamError("other_kind", `"${file.name}" is not a text file: it is replaced with a \`file\`, not with \`text\`.`);
    if (!asText(p.text)) throw new DriveParamError("bad_text", "The new version needs its `text` or a `file`.");
    content = { textContent: str(p.text), contentMimeType: file.type };
  }
  await call(token, "upload_file_revision", { fileId: id, ...content }, 180_000, answer);
  return { id };
}
