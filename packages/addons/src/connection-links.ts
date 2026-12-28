import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

/**
 * The addresses a connection's tools gave during a task: an upload address a service handed
 * out, a download link of a finished file. `connection_file` sends a file to, or saves one
 * from, an address only when it is here: one a web page named, or the model wrote, is not.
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
  /** From a tool that only reads outside content (a search, a page reader): what it returns is
   *  somebody else's text, so an address in it was not issued by the connection. A file may be
   *  saved from it, as from any public page; nothing is sent to it. */
  reader?: true;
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
      if (url.length <= MAX_URL && out.size < MAX_LINKS) { try { new URL(url); out.add(url); } catch { /* not an address */ } }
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

async function read(dir: string): Promise<ConnectionLink[]> {
  try {
    const list = JSON.parse(await readFile(path.join(dir, FILE), "utf8"));
    return Array.isArray(list) ? list.filter((l) => l && typeof l.url === "string" && typeof l.server === "string") : [];
  } catch { return []; }
}

// One writer at a time for a folder: two tools of the same round end together.
const writing = new Map<string, Promise<void>>();

/** Records the addresses in a result of one of `server`'s tools, in the task's folder. */
export function noteConnectionLinks(dir: string | undefined, server: string | undefined, result: unknown, from: { args?: unknown; reader?: boolean } = {}): Promise<void> {
  if (!dir || !server) return Promise.resolve();
  // An address the call itself carried is the caller's, echoed back: the connection did not give it.
  const sent = new Set(linksIn(from.args));
  const urls = linksIn(result).filter((u) => !sent.has(u));
  if (!urls.length) return Promise.resolve();
  const next = (writing.get(dir) ?? Promise.resolve()).then(async () => {
    const have = await read(dir);
    const known = new Map(have.map((l) => [l.url, l]));
    for (const url of urls) {
      const had = known.get(url);
      // Once read out of outside content, an address stays so, whoever repeats it later.
      if (had) { if (from.reader && !had.reader) had.reader = true; continue; }
      const link: ConnectionLink = from.reader ? { url, server, reader: true } : { url, server };
      have.push(link); known.set(url, link);
    }
    const file = path.join(dir, FILE);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(have.slice(-MAX_LINKS)), { mode: 0o600 });
  }).catch(() => { /* a record that cannot be written only means the address is refused later */ });
  writing.set(dir, next);
  return next;
}

const placeOf = (url: string): string | null => { try { const u = new URL(url); return u.protocol === "https:" ? `${u.host}${u.pathname}` : null; } catch { return null; } };

/**
 * The address a connection gave that `url` points at, in one of these task folders, with the
 * connection that gave it. The model names the place (host and path); the address used is the
 * recorded one, whole. So a signed address works even though the model never holds it whole
 * (the secret redaction strikes the key id inside it), and nothing the model writes after the
 * `?` is ever sent anywhere.
 */
export async function connectionLink(dirs: (string | undefined)[] | undefined, url: string): Promise<ConnectionLink | undefined> {
  // Every record of the chain is read before choosing: one of them may say the place came from outside content.
  const place = placeOf(url);
  if (!place) return undefined;
  let found: ConnectionLink | undefined; let reader = false;
  for (const dir of dirs ?? []) {
    if (!dir) continue;
    await writing.get(dir);
    const same = (await read(dir)).filter((l) => placeOf(l.url) === place);
    if (same.some((l) => l.reader)) reader = true;
    // The same place more than once: the exact one, else the most complete, the latest first.
    found ??= same.find((l) => l.url === url) ?? same.reverse().sort((a, b) => b.url.length - a.url.length)[0];
  }
  return found && (reader ? { ...found, reader: true } : found);
}

/** The connection that gave the address `url` points at, if any. */
export async function connectionOfLink(dirs: (string | undefined)[] | undefined, url: string): Promise<string | undefined> {
  return (await connectionLink(dirs, url))?.server;
}
