/**
 * Lists inside tool results: what a search, a feed, a mailbox or an API answers is a list of
 * items, and its beginning says nothing about the rest. The vault (vault.ts) uses this to show
 * the model every item, shortened, instead of the first screen of the text.
 *
 * Read by shape, never by tool: a JSON array of objects (at the root or a few keys down), or
 * text whose lines at the margin all start an item (`- `, `1. `, `[id] `) with its details
 * indented below, or blocks of `Title:` and `URL:`.
 */

/** A list up to this size is shown whole; a longer one, item by item within this room. */
export const LIST_SHOWN_CHARS = 6_000;
const MIN_ITEM_CHARS = 120;
const MAX_ITEM_CHARS = 1_500;
const MAX_HEADER_CHARS = 600;
const MAX_URL_CHARS = 500;

export interface ResultList {
  /** What comes before the items: the query, a total, the title of a feed. */
  header: string;
  /** What comes after them: how to ask for the next page, what the call cost. */
  footer: string;
  /** Each item whole, as text. */
  items: string[];
  /** The item in at most about `room` characters. Its address is never cut in half. */
  brief(i: number, room: number): string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`);

const TITLE_KEYS = ['title', 'name', 'full_name', 'subject', 'headline', 'label'];
const URL_KEYS = ['url', 'html_url', 'link', 'href', 'permalink', 'web_url'];

function briefObject(item: Record<string, unknown>, room: number): string {
  const text = (k: string) => (typeof item[k] === 'string' && (item[k] as string).trim() ? oneLine(item[k] as string) : '');
  const titleKey = TITLE_KEYS.find((k) => text(k));
  const urlKey = URL_KEYS.find((k) => /^https?:\/\//.test(text(k)));
  const url = urlKey ? text(urlKey) : '';
  const first = [titleKey ? clip(text(titleKey), 200) : '', url.length <= MAX_URL_CHARS ? url : '(long address: read the item)'].filter(Boolean).join(' — ');
  // The short facts first (a date, a state, a price), then what is left of the room for the long text.
  const rest = Object.entries(item)
    .filter(([k, v]) => k !== titleKey && k !== urlKey && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.trim())))
    .map(([k, v]) => ({ k, v: oneLine(String(v)) }))
    .sort((a, b) => Number(a.v.length > 80) - Number(b.v.length > 80));
  let out = first;
  for (const { k, v } of rest) {
    const left = room - out.length - k.length - 5;
    if (left < 12) break;
    out += `${out ? ' · ' : ''}${k}: ${clip(v, left)}`;
  }
  return out || clip(oneLine(JSON.stringify(item)), room);
}

function jsonList(text: string): ResultList | null {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return null;
  let root: unknown;
  try { root = JSON.parse(t); } catch { return null; }
  const total = JSON.stringify(root).length;
  let best: { list: unknown[]; size: number } | null = null;
  const look = (v: unknown, depth: number) => {
    if (Array.isArray(v)) {
      if (v.length < 2 || !v.every((x) => isObject(x) || typeof x === 'string')) return;
      const size = JSON.stringify(v).length;
      if (!best || size > best.size) best = { list: v, size };
    } else if (isObject(v) && depth < 3) for (const x of Object.values(v)) look(x, depth + 1);
  };
  look(root, 0);
  const found = best as { list: unknown[]; size: number } | null;
  // Most of the result: otherwise the list is a detail of something else.
  if (!found || found.size < total * 0.5) return null;
  const header = isObject(root)
    ? Object.entries(root).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v) && v !== '').map(([k, v]) => `${k}: ${clip(oneLine(String(v)), 200)}`).join(' · ')
    : '';
  return {
    header: clip(header, MAX_HEADER_CHARS),
    footer: '',
    items: found.list.map((x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 2))),
    brief: (i, room) => { const x = found.list[i]; return isObject(x) ? briefObject(x, room) : clip(oneLine(String(x)), room); },
  };
}

const ITEM_STARTS = [/^[-*•] +\S/, /^\[[^\]\s]+\] +\S/, /^\d+[.)] +\S/];

function textList(text: string): ResultList | null {
  const lines = text.split('\n');
  let starts: number[] = [];
  let end = lines.length;
  const blocks = lines.flatMap((l, i) => (/^Title: *\S/.test(l) && lines.slice(i + 1, i + 4).some((x) => /^URL: *\S/.test(x)) ? [i] : []));
  if (blocks.length >= 2) starts = blocks;
  else {
    const first = lines.findIndex((l) => ITEM_STARTS.some((re) => re.test(l)));
    const kind = first < 0 ? undefined : ITEM_STARTS.find((re) => re.test(lines[first]));
    if (!kind) return null;
    const loose: number[] = [];
    for (let i = first; i < lines.length; i++) {
      if (kind.test(lines[i])) starts.push(i);
      else if (/^\S/.test(lines[i])) loose.push(i);
    }
    const lastStart = starts[starts.length - 1];
    end = loose.find((i) => i > lastStart) ?? lines.length;
    const other = loose.filter((i) => i < lastStart).length;
    // Text at the margin between the items: an article with a list in it, not a list.
    if (starts.length < 3 || other > Math.max(1, starts.length * 0.1)) return null;
  }
  const header = lines.slice(0, starts[0]).join('\n').trim();
  const footer = lines.slice(end).join('\n').trim();
  if (header.length > MAX_HEADER_CHARS || footer.length > MAX_HEADER_CHARS) return null;
  const items = starts.map((s, i) => lines.slice(s, starts[i + 1] ?? end).join('\n').trimEnd());
  return {
    header,
    footer,
    items,
    brief: (i, room) => {
      const [top, ...body] = items[i].split('\n');
      const url = /https?:\/\/[^\s<>"')\]]+/.exec(items[i])?.[0] ?? '';
      let out = clip(oneLine(top), Math.max(200, room - url.length - 3));
      if (url && !out.includes(url)) out += url.length <= MAX_URL_CHARS ? ` — ${url}` : ' — (long address: read the item)';
      const rest = oneLine(body.join(' ').replace(url, ' '));
      const left = room - out.length - 3;
      return rest && left >= 12 ? `${out} · ${clip(rest, left)}` : out;
    },
  };
}

/** The list a tool result is, or null when it is something else. */
export function resultList(text: string): ResultList | null {
  return jsonList(text) ?? textList(text);
}

/** The items from `from` (1 is the first), shortened to share the room; `next` is the first one left out. */
export function outlineList(list: ResultList, from = 1, room = LIST_SHOWN_CHARS): { text: string; next: number | null } {
  const start = Math.max(1, Math.min(Math.floor(from), list.items.length));
  const share = Math.max(MIN_ITEM_CHARS, Math.min(MAX_ITEM_CHARS, Math.floor(room / (list.items.length - start + 1)) - 6));
  const out: string[] = [];
  let used = 0;
  for (let i = start - 1; i < list.items.length; i++) {
    const line = `(${i + 1}) ${list.brief(i, share)}`;
    if (out.length && used + line.length > room) return { text: out.join('\n'), next: i + 1 };
    out.push(line);
    used += line.length + 1;
  }
  return { text: out.join('\n'), next: null };
}
