/**
 * drive-mcp.ts — Google Drive through Google's own MCP server, the road Google's terms ask of
 * a tool driven by an AI agent. There is no other one here: what the server does not do,
 * HydraOps does not do in Drive.
 *
 * A closed table of reading operations: search, info, read, download. What the caller gives is
 * checked and the server's query is built here, so the text an agent searches for is always a
 * quoted value and never a piece of the query.
 */
import { GoogleMcpError, runTool, type GoogleMcpServer } from "./google-mcp.js";

const SERVER: GoogleMcpServer = { product: "Drive", url: () => (process.env.GOOGLE_DRIVE_MCP_BASE || "https://drivemcp.googleapis.com/mcp/v1").replace(/\/$/, "") };

/** The server gives a file's content up to this size (measured: its own error names 10 MB). */
export const DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024;
const PAGE_MAX = 50;
const ID_RE = /^[A-Za-z0-9_-]{5,200}$/;

export class DriveParamError extends Error { constructor(public code: string, message: string) { super(message); } }

/** A file or a folder, as the rest of HydraOps sees it. */
export interface DriveFile {
  id: string; name: string; type: string; folder: boolean;
  size?: number; created?: string; modified?: string; owner?: string; parent?: string; link?: string; trashed?: boolean;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const FOLDER = "application/vnd.google-apps.folder";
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
function fileId(v: unknown, what = "file"): string {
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

export const OPS = ["search", "info", "read", "download"] as const;
export type DriveOp = (typeof OPS)[number];
export const isOp = (v: unknown): v is DriveOp => OPS.includes(v as DriveOp);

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

const call = (token: string, name: string, args: Record<string, unknown>, timeoutMs?: number) => runTool(SERVER, token, name, args, { timeoutMs });
const info = async (token: string, id: string): Promise<DriveFile> => toFile(await call(token, "get_file_metadata", { fileId: id, excludeContentSnippets: true }));

/** Whether the server takes this account's token at all: one small search, its answer not used. */
export async function probe(token: string): Promise<void> { await call(token, "list_recent_files", { pageSize: 1, excludeContentSnippets: true }, 30_000); }

export async function readOp(token: string, op: DriveOp, p: Record<string, unknown>): Promise<any> {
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
  const file = await info(token, id);
  if (file.folder) throw new DriveParamError("is_folder", `"${file.name}" is a folder: search with folder="${id}" lists what is in it.`);
  if (file.type === SHORTCUT) throw new DriveParamError("is_shortcut", `"${file.name}" is a shortcut to another file: search for the file it points to.`);
  if (op === "read") {
    const downloaded = async () => { const d = await call(token, "download_file_content", { fileId: id }, 90_000); return PLAIN.test(str(d?.mimeType)) ? Buffer.from(str(d?.content), "base64").toString("utf-8").replace(/^\uFEFF/, "") : ""; };
    // A text file as it is: read_file_content escapes a .md's marks, and gives nothing for a very short one.
    if (PLAIN.test(file.type) && (file.size ?? 0) <= DOWNLOAD_MAX_BYTES) return { file, text: await downloaded() };
    let text = str((await call(token, "read_file_content", { fileId: id }, 90_000))?.fileContent);
    // The server sometimes names a Google document and gives no text of it, and gives it when downloaded.
    if (!text.trim() && file.type.startsWith("application/vnd.google-apps.")) {
      try { text = await downloaded(); }
      catch (e) { if (!(e instanceof GoogleMcpError) || e.kind !== "failed") throw e; } // a kind with no text form
    }
    return { file, text };
  }
  // download
  if (file.size !== undefined && file.size > DOWNLOAD_MAX_BYTES) throw new DriveParamError("too_large", `"${file.name}" is ${(file.size / 1024 / 1024).toFixed(1)} MB and Google's Drive MCP server gives files up to ${DOWNLOAD_MAX_BYTES / 1024 / 1024} MB. The user opens it in Drive${file.link ? `: ${file.link}` : "."}`);
  const native = file.type.startsWith("application/vnd.google-apps.");
  const wanted = str(p.as);
  if (wanted && !native) throw new DriveParamError("bad_format", `"${file.name}" is not a Google document: it is saved as it is, without \`as\`.`);
  if (wanted && !AS[wanted]) throw new DriveParamError("bad_format", `A Google document is saved as ${Object.keys(AS).join(", ")}, or in its Office form when \`as\` is not given.`);
  const form = native ? (wanted ? AS[wanted] : EXPORTS[file.type]) : undefined;
  if (native && !form) throw new DriveParamError("bad_format", `"${file.name}" (${file.type}) has no form that can be saved. The user opens it in Drive${file.link ? `: ${file.link}` : "."}`);
  const out = await call(token, "download_file_content", { fileId: id, ...(form ? { exportMimeType: form.mime } : {}) }, 110_000);
  if (typeof out?.content !== "string") throw new GoogleMcpError("failed", `Google's Drive MCP server gave no content for "${file.name}".`, 502);
  const name = form && !file.name.toLowerCase().endsWith(form.ext) ? `${file.name}${form.ext}` : file.name;
  return { file: { ...file, name }, content: out.content, type: str(out.mimeType) || form?.mime || file.type };
}
