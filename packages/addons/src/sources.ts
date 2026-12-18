/**
 * Sources of an answer: the URLs the agent's tools actually opened or were shown
 * while it worked. They are stored with the task result, listed under the reply
 * and fed back into the conversation history — so a later "give me the link" is
 * answered with a real address instead of a plausible-looking guess.
 */
import { createHash } from 'node:crypto';
export interface ToolSource {
  url: string;
  title?: string;
  /** read = the agent opened this page; found = it appeared in search results. */
  kind: 'read' | 'found';
  /** Tool that produced it (fetch_url, web_search, …). */
  via: string;
  /**
   * For a page that was read: a short hash of what the tool returned. Two runs of a
   * scheduled task that read the same page and got the same digest saw the same content
   * (see @hydraops/db cron-dedup.ts).
   */
  digest?: string;
}

/** The digest of a tool result: whitespace does not count. */
export function contentDigest(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
}

/** `seen`: every address that appeared anywhere in the tool's result (links inside a page
 *  it read, for instance) — not listed as sources, but the model did see them. */
export type ToolSourceSink = (sources: ToolSource[], seen?: string[]) => void;

const MAX_PER_CALL = 12;
export const MAX_SOURCES_READ = 10;
export const MAX_SOURCES_FOUND = 15;
const MAX_SEEN_PER_CALL = 200;
export const MAX_SEEN = 300;

// Tools whose plain-text output is worth scanning for URLs.
const SCANNABLE = /search|perplexity|browse|crawl|scrape/i;
// A post as the X tools write it: "[id] @handle · …", its address on the next line, then its text.
// Only "\n" starts a line here (no /m: it would also take \r, U+2028 and U+2029, which a post's
// text may carry), and the address must be the heading's own author's.
const X_POST = /(?<![^\n])\[\d{1,25}\] @(\w{1,30})([^\n]{0,300})\n {2}(https:\/\/x\.com\/(\w{1,30})\/status\/\d{1,25})\n {2}([^\n]{0,200})/g;
// Its day and its likes, from the heading: what tells two posts of one author apart afterwards.
const X_POST_WHEN = /· (\d{4}-\d\d-\d\d)[^·\n]{0,10}· (♥ [\d,]{1,12})/;

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  while (s && '.,;:!?)]}>"\''.includes(s[s.length - 1])) s = s.slice(0, -1);
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    // Never list the app's own plumbing (key-proxy, local API, local models).
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

// One negated character class, no nesting: linear on any input.
const URL_SCAN = /https?:\/\/[^\s<>"'`)\]}]+/g;

/** What a tool call contributes: from its arguments, its structured output, or its text. */
export function extractSources(toolName: string, args: any, result: unknown): ToolSource[] {
  const out: ToolSource[] = [];
  const seen = new Set<string>();
  const add = (url: unknown, kind: ToolSource['kind'], title?: unknown) => {
    const clean = cleanUrl(url);
    if (!clean || seen.has(clean) || out.length >= MAX_PER_CALL) return;
    seen.add(clean);
    const t = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    out.push({ url: clean, kind, via: toolName, ...(t ? { title: t } : {}) });
  };

  const text = typeof result === 'string' ? result : '';
  const failed = /^(⛔|error\b|failed\b|could not\b|fetch error\b|search error\b)/i.test(text.trim());

  // The page the agent asked to open (fetch_url, youtube_transcript, browser-like MCP tools).
  if (!failed) {
    for (const key of ['url', 'videoUrl', 'video_url', 'link']) add(args?.[key], 'read');
  }
  // The browser panel: the tab's address and title head the result ("[Browser tab: …]" / "URL: …").
  if (!failed && toolName === 'browser_read') {
    const m = /^\[Browser tab: ([^\]]*)\]\nURL: (\S+)/.exec(text);
    if (m) add(m[2], 'read', m[1]);
  }
  if (failed || !text) return out;

  // Search tools return a JSON list of { title, link|url, snippet }.
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
      for (const item of list) add(item?.link ?? item?.url, 'found', item?.title);
      if (out.length) return out;
    } catch { /* not JSON after all: fall through to the text scan */ }
  }

  // X: each post a tool lists comes with its own address under its heading. Those go first, with
  // who wrote it, its day, its likes and how it starts, so that a later "give me the link" needs no second search
  // (which X bills). The shortened links inside the posts' text follow, as before.
  if (/^x_/.test(toolName)) {
    for (const m of text.slice(0, 40_000).matchAll(X_POST)) {
      if (m[1].toLowerCase() !== m[4].toLowerCase()) continue;
      const at = X_POST_WHEN.exec(m[2]);
      add(m[3], 'found', `@${m[1]}${at ? ` · ${at[1]} · ${at[2]}` : ''}: ${m[5]}`.slice(0, 140));
    }
  }
  if (SCANNABLE.test(toolName)) {
    for (const m of text.slice(0, 40_000).matchAll(URL_SCAN)) add(m[0], 'found');
  }
  return out;
}

/** Every address in a tool result, cleaned the same way as sources. */
export function extractSeenUrls(result: unknown): string[] {
  let text = '';
  if (typeof result === 'string') text = result;
  else { try { text = JSON.stringify(result) ?? ''; } catch { text = ''; } }
  const out = new Set<string>();
  for (const m of text.slice(0, 60_000).matchAll(URL_SCAN)) {
    const clean = cleanUrl(m[0]);
    if (clean) out.add(clean);
    if (out.size >= MAX_SEEN_PER_CALL) break;
  }
  return [...out];
}

/** Collects the sources of one task: deduplicated, capped, "read" wins over "found". */
export function createSourceCollector() {
  const byUrl = new Map<string, ToolSource>();
  const seenUrls = new Set<string>();
  const addSeen = (url: string) => { if (seenUrls.size < MAX_SEEN) seenUrls.add(url); };
  return {
    sink: ((sources: ToolSource[], seen?: string[]) => {
      for (const s of sources) addSeen(s.url);
      for (const u of seen ?? []) addSeen(u);
      for (const s of sources) {
        const prev = byUrl.get(s.url);
        if (!prev) byUrl.set(s.url, s);
        else if (prev.kind === 'found' && s.kind === 'read') byUrl.set(s.url, { ...s, title: s.title ?? prev.title });
        else if (s.kind === 'read' && s.digest) byUrl.set(s.url, { ...prev, title: prev.title ?? s.title, digest: s.digest });
        else if (!prev.title && s.title) byUrl.set(s.url, { ...prev, title: s.title });
      }
    }) as ToolSourceSink,
    /** Everything the task's tools opened, found or showed: the chat checks reply links against it. */
    seen(): string[] {
      return [...seenUrls];
    },
    list(): ToolSource[] {
      const all = [...byUrl.values()];
      return [
        ...all.filter((s) => s.kind === 'read').slice(0, MAX_SOURCES_READ),
        ...all.filter((s) => s.kind === 'found').slice(0, MAX_SOURCES_FOUND),
      ];
    },
  };
}

/** How the sources note starts; what follows it is one "- …" line per address. */
const SOURCES_NOTE_HEAD = '[Sources consulted for this answer';

/**
 * The row of the history whose answer carries the sources note: the newest one that
 * read or found pages. `rows` come as loadRecentChannelHistory returns them, newest first.
 *
 * One note, not one per answer: a chat where every past answer ends in "sources
 * consulted: <the same page> (opened)" tells a small model that the page is already
 * read, and it answers the next "check it again" from the history without calling a
 * tool (measured with a 12B local model: it went for the page 0 times of 5 with the
 * note on nineteen answers, 4 of 4 with the note on the newest only).
 */
export function sourcesNoteRow<T extends { resultMeta?: any }>(rows: T[]): T | undefined {
  return rows.find((r) => Array.isArray(r?.resultMeta?.sources) && r.resultMeta.sources.length > 0 && historyText(r.resultMeta));
}

function historyText(resultMeta: any): string {
  return withoutSourcesNote(String(resultMeta?.text || resultMeta?.preview || resultMeta?.raw || ''));
}

/**
 * The assistant turn as the model sees it in the history: its text and, for the one
 * answer picked by sourcesNoteRow, the real addresses behind it. Without them a
 * follow-up question about "the link" has nothing to draw on but the model's imagination.
 */
export function historyAssistantText(resultMeta: any, withSources: boolean): string {
  const text = historyText(resultMeta);
  const sources: ToolSource[] = Array.isArray(resultMeta?.sources) ? resultMeta.sources : [];
  if (!withSources || !text || !sources.length) return text;
  const lines = sources.slice(0, 12).map((s) => `- ${s.title ? `${s.title} — ` : ''}${s.url}${s.kind === 'read' ? ' (opened)' : ''}`);
  return `${text}\n\n${SOURCES_NOTE_HEAD} — real URLs, quote them verbatim when asked for a link]\n${lines.join('\n')}`;
}

/**
 * An answer without the sources note a model copied into it from the history (the note
 * is for the model; the chat shows the sources on its own). Only the note goes: its
 * heading line and the "- …" lines right under it.
 */
export function withoutSourcesNote(text: string): string {
  if (typeof text !== 'string') return text;
  let out = text;
  for (let at = out.indexOf(SOURCES_NOTE_HEAD); at >= 0; at = out.indexOf(SOURCES_NOTE_HEAD)) {
    const lines = out.slice(at).split('\n');
    let n = 1;
    while (n < lines.length && /^\s*-\s/.test(lines[n])) n++;
    const rest = lines.slice(n).join('\n');
    out = `${out.slice(0, at).trimEnd()}${rest.trim() ? `\n\n${rest.replace(/^\n+/, '')}` : ''}`;
  }
  return out.trim() ? out : text;
}
