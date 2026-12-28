import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

/**
 * The addresses a connection's tools gave during a task: an upload address a service handed
 * out, a download link of a finished file. `connection_file` saves a file from an address
 * only when it is here, and sends a file only to one that was ISSUED: returned by a tool
 * that does not read outside content, and never seen in outside content or in a call's own
 * arguments. Everything else fails closed.
 *
 * Kept in the task's own folder, since the call that receives an address and the call that
 * uses it are often in different runs: an approved call runs outside its task, and the task
 * that continues it is another one. A task reads its own record and those of the tasks it
 * continues.
 */
const FILE = path.join(".links", "connection-links.json");
const MAX_LINKS = 400;
const MAX_OUTSIDE = 5000;
const MAX_URL = 8000;
const MAX_SCAN = 2_000_000;
const URL_RE = /https?:\/\/[^\s"'<>\\`^{}|]+/gi;

export interface ConnectionLink {
  url: string; server: string;
  /** Returned by a tool that does not read outside content: the connection itself gave it. */
  issued?: true;
}
interface Record_ {
  links: ConnectionLink[];
  /** Places (host and path) seen in outside content or in a call's own arguments. Never
   *  pushed out by ordinary links: nothing is sent to one of them, whoever repeats it. */
  outside: string[];
  /** The list of outside places could not be kept whole: nothing more is sent from this task. */
  full?: true;
}
/** A link as `connection_file` may use it. */
export interface FoundLink { url: string; server: string; /** A file may be sent to it. */ sendable: boolean }

/** Host and path of an address, whatever its scheme and letter case; null when it is none. */
export function placeOf(url: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    return u.host ? `${u.host}${u.pathname}` : null;
  } catch { return null; }
}

function scan(value: unknown): { urls: string[]; whole: boolean; strings: string[] } {
  const out = new Set<string>(); const strings: string[] = [];
  let budget = MAX_SCAN; let whole = true;
  const text = (s: string, depth: number) => {
    if (budget <= 0) { whole = false; return; }
    if (s.length > budget) whole = false;
    const part = s.slice(0, budget); budget -= part.length;
    if (strings.length < 2000) strings.push(part);
    // A result is often JSON inside a text part: its addresses are read from the values, where
    // nothing is escaped, and from the text as it is too.
    const t = part.trim();
    if (depth < 4 && (t.startsWith("{") || t.startsWith("["))) { try { walk(JSON.parse(t), depth + 1); } catch { /* not JSON */ } }
    // JSON that sits after other text keeps its escapes: an escaped & would cut the address short.
    for (const m of part.replace(/\\u0026/gi, "&").matchAll(URL_RE)) {
      const url = m[0].replace(/[),.;:!?\]]+$/, "");
      if (url.length > MAX_URL) { whole = false; continue; }
      try { new URL(url); out.add(url); } catch { /* not an address */ }
    }
  };
  const walk = (v: unknown, depth: number) => {
    if (depth > 12) { whole = false; return; }
    if (typeof v === "string") text(v, depth);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(value, 0);
  return { urls: [...out], whole, strings };
}

/** Every https address in a tool's result, whole (a signed address is its query). */
export function linksIn(result: unknown): string[] {
  return scan(result).urls.filter((u) => /^https:\/\//i.test(u));
}

/** The places a call's arguments name: with any scheme, or with none ("host/path"). */
function placesInArgs(args: unknown): { places: string[]; whole: boolean } {
  const s = scan(args); const places = new Set<string>();
  for (const u of s.urls) { const p = placeOf(u); if (p) places.add(p); }
  for (const str of s.strings) {
    const t = str.trim();
    if (t.length <= MAX_URL && /^[^\s/]+\.[^\s/]+\/\S*$/.test(t)) { const p = placeOf(t); if (p) places.add(p); }
  }
  return { places: [...places], whole: s.whole };
}

async function read(dir: string): Promise<Record_> {
  try {
    const r = JSON.parse(await readFile(path.join(dir, FILE), "utf8"));
    if (!r || !Array.isArray(r.links) || !Array.isArray(r.outside)) throw new Error("not a record");
    return { links: r.links.filter((l: any) => l && typeof l.url === "string" && typeof l.server === "string"), outside: r.outside.filter((p: any) => typeof p === "string"), ...(r.full ? { full: true as const } : {}) };
  } catch (e: any) {
    // No record yet is an empty one. A record that cannot be read is not: nothing is sent.
    return e?.code === "ENOENT" ? { links: [], outside: [] } : { links: [], outside: [], full: true };
  }
}

// One writer at a time for a folder: two tools of the same round end together.
const writing = new Map<string, Promise<void>>();

/**
 * Records what a result of one of `server`'s tools says about addresses, in the task's folder.
 * `issuer`: the tool does not read outside content, so an address in its result is the
 * connection's own. Otherwise its addresses can be saved from, and their places are outside.
 * A place the call itself named, and that was not issued before, is outside too.
 */
export function noteConnectionLinks(dir: string | undefined, server: string | undefined, result: unknown, from: { args?: unknown; issuer?: boolean } = {}): Promise<void> {
  if (!dir || !server) return Promise.resolve();
  const found = scan(result); const named = placesInArgs(from.args);
  const urls = found.urls.filter((u) => /^https:\/\//i.test(u));
  if (!urls.length && !named.places.length && found.whole) return Promise.resolve();
  const next = (writing.get(dir) ?? Promise.resolve()).then(async () => {
    const rec = await read(dir);
    const outside = new Set(rec.outside);
    const issuedPlaces = new Set(rec.links.filter((l) => l.issued).map((l) => placeOf(l.url)));
    // The caller's own addresses first: echoed back, they are not the connection's.
    for (const p of named.places) if (!issuedPlaces.has(p)) outside.add(p);
    if (!named.whole) rec.full = true;
    if (!from.issuer) {
      for (const u of found.urls) { const p = placeOf(u); if (p) outside.add(p); }
      // Outside content that could not be read to its end may name places that were missed.
      if (!found.whole) rec.full = true;
    }
    const known = new Map(rec.links.map((l) => [l.url, l]));
    for (const url of urls) {
      if (known.has(url)) continue;
      const link: ConnectionLink = from.issuer && !outside.has(placeOf(url) ?? "") ? { url, server, issued: true } : { url, server };
      rec.links.push(link); known.set(url, link);
    }
    if (outside.size > MAX_OUTSIDE) rec.full = true;
    const kept: Record_ = { links: rec.links.slice(-MAX_LINKS), outside: [...outside].slice(0, MAX_OUTSIDE), ...(rec.full ? { full: true as const } : {}) };
    const file = path.join(dir, FILE);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(kept), { mode: 0o600 });
  }).catch(() => { /* a record that cannot be written only means the address is refused later */ });
  writing.set(dir, next);
  return next;
}

/**
 * The address a connection gave that `url` points at, in these task folders. The model names
 * the place (host and path); the address used is the recorded one, whole. So a signed address
 * works even though the model never holds it whole (the secret redaction strikes the key id
 * inside it), and nothing the model writes after the `?` is ever sent anywhere.
 * `sendable` only when the place was issued and no record of the chain says otherwise.
 */
export async function connectionLink(dirs: (string | undefined)[] | undefined, url: string): Promise<FoundLink | undefined> {
  const place = /^https:\/\//i.test(url) ? placeOf(url) : null;
  if (!place) return undefined;
  let found: ConnectionLink | undefined; let blocked = false;
  // Every record of the chain is read before choosing: any of them may say the place is outside.
  for (const dir of dirs ?? []) {
    if (!dir) continue;
    await writing.get(dir);
    const rec = await read(dir);
    if (rec.full || rec.outside.includes(place)) blocked = true;
    const same = rec.links.filter((l) => placeOf(l.url) === place);
    if (same.some((l) => !l.issued)) blocked = true;
    // The same place more than once: the exact one, else the most complete, the latest first.
    found ??= same.find((l) => l.url === url) ?? same.reverse().sort((a, b) => b.url.length - a.url.length)[0];
  }
  return found && { url: found.url, server: found.server, sendable: !blocked && found.issued === true };
}

/** The connection that gave the address `url` points at, if any. */
export async function connectionOfLink(dirs: (string | undefined)[] | undefined, url: string): Promise<string | undefined> {
  return (await connectionLink(dirs, url))?.server;
}
