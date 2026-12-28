import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

/**
 * The addresses a connection's tools gave during a task: an upload address a service handed
 * out, a download link of a finished file. `connection_file` saves a file from an address
 * only when it is here, and sends a file only to one marked ISSUED.
 *
 * Issued is a permission somebody gave, not something worked out from what a tool looks
 * like: the address came from a tool that the connection's own entry names in `uploadTools`
 * (the user wrote it, or a preset they installed did). It is a list of what is allowed and
 * nothing else: an address that is not on it, a record that was not written or cannot be
 * read, a tool nobody named, all end the same way, with nothing sent.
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
  /** Returned by a tool the connection's entry names in `uploadTools`: a file may be sent to it. */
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

/**
 * The host of an address, only when it is written in its plain form already: lower case or
 * not, but with no other spelling of the same host (an international name, full-width
 * letters, another kind of dot). An address written any other way is never one to send to.
 */
export function canonicalHost(url: string): string | null {
  try {
    const raw = /^https:\/\/([^\/?#]+)/i.exec(url)?.[1]?.toLowerCase();
    const host = new URL(url).host;
    return raw === host && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(host) && !host.includes("xn--") ? host : null;
  } catch { return null; }
}

/** Whether the call's own arguments name this host, in a key or a value, however it is written. */
function namedInArgs(host: string, args: unknown): boolean {
  if (args === undefined || args === null) return false;
  let text: string;
  try { text = JSON.stringify(args) ?? ""; } catch { return true; }
  // Every spelling brought to one: compatibility forms, the other dots, invisible characters,
  // and percent escapes, each decoded on its own so that a stray % stops nothing.
  const fold = (t: string) => t.normalize("NFKC").replace(/[\u3002\uFF0E\uFF61]/g, ".").replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "").toLowerCase();
  let plain = fold(text);
  for (let i = 0; i < 3; i++) plain = fold(plain.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } }));
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  // An international name in the arguments is compared in the form an address carries it.
  const puny = [...plain.matchAll(/[^\s"'\\/:@?#,{}\[\]]+\.[^\s"'\\/:@?#,{}\[\]]+/g)].some((m) => { try { return new URL(`https://${m[0]}`).hostname === name; } catch { return false; } });
  return !name || text.toLowerCase().includes(name) || plain.includes(name) || puny;
}

async function read(dir: string): Promise<ConnectionLink[]> {
  try {
    const list = JSON.parse(await readFile(path.join(dir, FILE), "utf8"));
    return Array.isArray(list) ? list.filter((l) => l && typeof l.url === "string" && typeof l.server === "string") : [];
  } catch { return []; }
}

// One writer at a time for a folder: two tools of the same round end together.
const writing = new Map<string, Promise<void>>();

/**
 * Records the addresses in a result of one of `server`'s tools, in the task's folder.
 * `issuer`: the connection's entry names this tool in `uploadTools`. Even then, an address
 * on a host the call itself named is not issued: the tool gave back what it was handed.
 */
export function noteConnectionLinks(dir: string | undefined, server: string | undefined, result: unknown, from: { args?: unknown; issuer?: boolean } = {}): Promise<void> {
  if (!dir || !server) return Promise.resolve();
  const urls = linksIn(result);
  if (!urls.length) return Promise.resolve();
  const next = (writing.get(dir) ?? Promise.resolve()).then(async () => {
    const have = await read(dir);
    const known = new Set(have.map((l) => l.url));
    for (const url of urls) {
      // An address already recorded keeps what it was: one first seen without the permission
      // does not gain it later.
      if (known.has(url)) continue;
      const host = canonicalHost(url);
      const issued = from.issuer === true && host !== null && !namedInArgs(host, from.args);
      have.push(issued ? { url, server, issued: true } : { url, server }); known.add(url);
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
 * `sendable` only when every record of that place, in the whole chain, is marked issued.
 */
export async function connectionLink(dirs: (string | undefined)[] | undefined, url: string): Promise<FoundLink | undefined> {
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
  const pick = same.find((l) => l.url === url) ?? [...same].sort((a, b) => b.url.length - a.url.length)[0];
  // Every record of the place has to carry the permission: one that came without it, from
  // any tool of the chain, at any time, and nothing is sent there.
  return { url: pick.url, server: pick.server, sendable: same.every((l) => l.issued === true) };
}

/** The connection that gave the address `url` points at, if any. */
export async function connectionOfLink(dirs: (string | undefined)[] | undefined, url: string): Promise<string | undefined> {
  return (await connectionLink(dirs, url))?.server;
}
