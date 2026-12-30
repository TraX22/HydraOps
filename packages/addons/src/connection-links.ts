import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

/**
 * The addresses a connection's tools gave during a task: an upload address a service handed
 * out, a download link of a finished file. `connection_file` saves a file from an address
 * only when it is here, and sends a file only to one marked ISSUED.
 *
 * Issued is a fixed rule with two halves, both written in the connection's own entry by the
 * user or by a preset they installed: the address came from a tool named in `uploadTools`,
 * and it is on a host, under a folder, named in `uploadHosts`. Nothing is worked out from what a tool or an
 * address looks like, and nothing has to be noticed for the rule to hold: an address on any
 * other host, from any other tool, or that is not in the record, is not sent to.
 *
 * Kept in the task's own folder, since the call that receives an address and the call that
 * uses it are often in different runs: an approved call runs outside its task, and the task
 * that continues it is another one. A task reads its own record and those of the tasks it
 * continues.
 */
const FILE = path.join(".links", "connection-links.json");
const MAX_LINKS = 400;
const MAX_URL = 8000;
const MAX_SCAN = 2_000_000;
const URL_RE = /https:\/\/[^\s"'<>\\`^{}|]+/g;

export interface ConnectionLink {
  url: string; server: string;
  /** From a tool named in `uploadTools`, on a host named in `uploadHosts`: a file may be sent to it. */
  issued?: true;
}
/** A link as `connection_file` may use it. */
export interface FoundLink { url: string; server: string; /** A file may be sent to it. */ sendable: boolean }

/** Host and path of an https address; null for anything else. */
export function placeOf(url: string): string | null {
  try { const u = new URL(url); return u.protocol === "https:" && u.host ? `${u.host}${u.pathname}` : null; } catch { return null; }
}

/** Every https address in a tool's result, whole (a signed address is its query). */
export function linksIn(result: unknown): string[] {
  const out = new Set<string>();
  let budget = MAX_SCAN;
  const text = (s: string, depth: number) => {
    if (budget <= 0) return;
    const part = s.slice(0, budget); budget -= part.length;
    // A result is often JSON inside a text part: its addresses are read from the values, where
    // nothing is escaped, and from the text as it is too.
    const t = part.trim();
    if (depth < 4 && (t.startsWith("{") || t.startsWith("["))) { try { walk(JSON.parse(t), depth + 1); } catch { /* not JSON */ } }
    // JSON that sits after other text keeps its escapes: an escaped & would cut the address short.
    for (const m of part.replace(/\\u0026/gi, "&").matchAll(URL_RE)) {
      const url = m[0].replace(/[),.;:!?\]]+$/, "");
      if (url.length <= MAX_URL && out.size < MAX_LINKS && placeOf(url)) out.add(url);
    }
  };
  const walk = (v: unknown, depth: number) => {
    if (budget <= 0 || depth > 12) return;
    if (typeof v === "string") text(v, depth);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(result, 0);
  return [...out];
}

const PLAIN_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const PLAIN_PREFIX = /^(\/[A-Za-z0-9._~-]+)+\/$/;

// Storage where every customer's files are under the same host name, apart only by the first
// part of the path. Not the rule (the rule is below: every entry says how much of the host it
// means); only a stop for the commonest way of writing "the whole host" by mistake.
function isSharedStorage(host: string): boolean {
  const labels = host.split(".");
  const tail = (n: number) => labels.slice(-n).join(".");
  if (tail(2) === "amazonaws.com" || tail(3) === "amazonaws.com.cn") return labels[0] === "s3" || labels[0].startsWith("s3-");
  if (tail(2) === "googleapis.com" || host === "storage.cloud.google.com") return true;
  if (tail(2) === "digitaloceanspaces.com" || tail(2) === "linodeobjects.com" || tail(2) === "vultrobjects.com") return labels.length === 3;
  if (tail(2) === "backblazeb2.com" || tail(2) === "wasabisys.com" || tail(2) === "scw.cloud") return labels[0] === "s3";
  if (tail(2) === "aliyuncs.com") return labels.length === 3 && labels[0].startsWith("oss-");
  if (tail(2) === "myqcloud.com") return labels[0] === "cos";
  return false;
}

const partsOf = (entry: string): { host: string; prefix: string } => { const at = entry.indexOf("/"); return at < 0 ? { host: entry, prefix: "" } : { host: entry.slice(0, at), prefix: entry.slice(at) }; };

/**
 * An entry as `uploadHosts` takes it. It always says how much of the host it means: the
 * folder the uploads go under ("host/bucket/uploads/"), or the whole host, written on purpose
 * with a bare slash ("host/"). A host name alone is not an entry, and the whole of a host
 * known to be shared storage is not one either. The host is a plain name in lower case: no
 * port, no wildcard, no other spelling.
 */
export function isUploadHost(h: unknown): h is string {
  if (typeof h !== "string" || h.length > 400) return false;
  const { host, prefix } = partsOf(h);
  if (host.length > 253 || !PLAIN_HOST.test(host) || host.includes("xn--")) return false;
  if (prefix === "/") return !isSharedStorage(host);
  return PLAIN_PREFIX.test(prefix) && !prefix.split("/").some((part) => part === "." || part === "..");
}

/**
 * Whether an address is on one of the hosts a file may be uploaded to: the same name, written
 * plainly in the address itself, on the default port, with no user in it, and under the
 * entry's folder. The path is taken as it will be requested, and one that could be read in
 * two ways (a slash, a backslash or a dot hidden in an escape) is under no folder.
 */
export function onUploadHost(url: string, hosts: readonly string[] | undefined): boolean {
  if (!hosts?.length) return false;
  try {
    const u = new URL(url);
    const written = /^https:\/\/([^\/?#]+)/i.exec(url)?.[1]?.toLowerCase();
    if (u.protocol !== "https:" || u.port || u.username || u.password || written !== u.hostname) return false;
    const p = u.pathname;
    if (/%2f|%5c|%2e|%25|\\/i.test(p) || p.split("/").some((part) => part === "." || part === "..")) return false;
    return hosts.some((entry) => { if (!isUploadHost(entry)) return false; const { host, prefix } = partsOf(entry); return host === u.hostname && p.startsWith(prefix); });
  } catch { return false; }
}

async function read(dir: string): Promise<ConnectionLink[]> {
  try {
    const list = JSON.parse(await readFile(path.join(dir, FILE), "utf8"));
    return Array.isArray(list) ? list.filter((l) => l && typeof l.url === "string" && typeof l.server === "string") : [];
  } catch { return []; }
}

// What a service delivers as a link and the user wants as a file. Pictures are left out: a
// result is full of thumbnails and previews, and they are not what was asked for.
const DELIVERED = /\.(glb|gltf|fbx|obj|stl|usdz|3mf|ply|blend|zip|7z|tar|gz|pdf|docx|xlsx|pptx|csv|mp4|webm|mov|mp3|wav|ogg|m4a|psd|svg)$/i;

/** The names of the files a result links to, for the ones a user would want kept: at most three. */
export function deliveredFilesIn(result: unknown): string[] {
  const names = new Set<string>();
  for (const url of linksIn(result)) {
    let name = "";
    try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? ""); } catch { continue; }
    if (DELIVERED.test(name)) names.add(name.replace(/[^\p{L}\p{N}_.() -]+/gu, "_").slice(-80));
    if (names.size >= 3) break;
  }
  return [...names];
}

/**
 * What a connection's result ends with when it links to such a file and the agent can save
 * it. A link in a reply is not the file: it expires, and the chat shows nothing for it.
 */
export function saveNote(result: unknown): string {
  const names = deliveredFilesIn(result);
  if (!names.length) return "";
  return `\n\n[HydraOps: this result links to ${names.length === 1 ? "a file" : "files"} (${names.join(", ")}). A link expires and the chat shows nothing for it. To give the user the file, call connection_file with action "save" and the link; it is free and needs no approval.]`;
}

// One writer at a time for a folder: two tools of the same round end together.
const writing = new Map<string, Promise<void>>();

/**
 * Records the addresses in a result of one of `server`'s tools, in the task's folder.
 * `uploadHosts`: given only for a tool the connection's entry names in `uploadTools`; an
 * address of its result that is on one of them is issued.
 */
export function noteConnectionLinks(dir: string | undefined, server: string | undefined, result: unknown, from: { uploadHosts?: readonly string[] } = {}): Promise<void> {
  if (!dir || !server) return Promise.resolve();
  const urls = linksIn(result);
  if (!urls.length) return Promise.resolve();
  const next = (writing.get(dir) ?? Promise.resolve()).then(async () => {
    const have = await read(dir);
    const known = new Set(have.map((l) => `${l.issued ? 1 : 0} ${l.url}`));
    for (const url of urls) {
      const issued = onUploadHost(url, from.uploadHosts);
      const key = `${issued ? 1 : 0} ${url}`;
      if (known.has(key)) continue;
      have.push(issued ? { url, server, issued: true } : { url, server }); known.add(key);
    }
    const file = path.join(dir, FILE); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    // Whole or not at all: a record cut short by a crash would be read as empty.
    await writeFile(tmp, JSON.stringify(have.slice(-MAX_LINKS)), { mode: 0o600 });
    await rename(tmp, file);
  }).catch(() => { /* nothing recorded: the address is refused later, for sending and for saving */ });
  writing.set(dir, next);
  return next;
}

/**
 * The address a connection gave that `url` points at, in these task folders. The model names
 * the place (host and path); the address used is the recorded one, whole. So a signed address
 * works even though the model never holds it whole (the secret redaction strikes the key id
 * inside it), and nothing the model writes after the `?` is ever sent anywhere.
 * With `toSend`, only an issued record of that place is taken, and it is the one used.
 */
export async function connectionLink(dirs: (string | undefined)[] | undefined, url: string, toSend = false): Promise<FoundLink | undefined> {
  const place = placeOf(url);
  if (!place) return undefined;
  const same: ConnectionLink[] = [];
  for (const dir of dirs ?? []) {
    if (!dir) continue;
    await writing.get(dir);
    same.push(...(await read(dir)).filter((l) => placeOf(l.url) === place));
  }
  if (!same.length) return undefined;
  // The same place more than once: the exact one, else the most complete.
  const best = (list: ConnectionLink[]) => list.find((l) => l.url === url) ?? [...list].sort((a, b) => b.url.length - a.url.length)[0];
  const issued = same.filter((l) => l.issued === true);
  // To send: an issued record or none. What another tool said of the same place is not used.
  if (toSend) return issued.length ? { url: best(issued).url, server: best(issued).server, sendable: true } : { url: best(same).url, server: best(same).server, sendable: false };
  const pick = best(same);
  return { url: pick.url, server: pick.server, sendable: issued.length > 0 };
}

/** The connection that gave the address `url` points at, if any. */
export async function connectionOfLink(dirs: (string | undefined)[] | undefined, url: string): Promise<string | undefined> {
  return (await connectionLink(dirs, url))?.server;
}
