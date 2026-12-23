import { z } from "zod";
import { HydraTool } from "../../types.js";
import { loadHtml, MarkupTooDeepError } from "../../markup-depth.js";

const ENGINE = "DuckDuckGo";
const MAX_RESULTS = 5;

export type SearchPage =
  | { kind: "results"; results: { title: string; link: string; snippet: string }[] }
  | { kind: "none" }
  | { kind: "blocked"; status: number }
  | { kind: "http_error"; status: number }
  | { kind: "unreadable" };

// What tells the model that nothing was searched, in every failure message: a model that
// reads "no results" concludes the thing does not exist, or answers from memory as if it
// had looked.
const NOT_SEARCHED =
  'This is NOT "no results": nothing was searched. Do not conclude that the information does not exist, and do not answer as if you had searched.';
/**
 * What the agent does when nothing was searched. With another search tool of its own it goes
 * on with that one, unasked: the user gave it that tool. Only an agent with none stops to tell
 * the user, and tells them how it is fixed. `searxng` says whether the user's own SearXNG was
 * tried: one that failed is not recommended again.
 */
export function whatNow(searxng: "none" | "failed" = "none"): string {
  const fix = searxng === "failed"
    ? "they can look at their SearXNG in Tools \u2192 Docker (it was tried first and did not answer either), or give you another search tool"
    : "they can install SearXNG from Tools \u2192 Docker (a search engine of their own, with no key and no limit), or give you another search tool";
  return "WHAT TO DO NOW: if you have another search tool (brave_search, perplexity_search, or the tools of a search connection such as Exa or Tavily; "
    + "look in your list of tools, also among the ones you can still load), go on with this search there now, without asking the user: they gave it to you for this. "
    + `If you have none, your answer must tell the user, in a line or two, that web search is blocked and how it is fixed, even when you found the answer another way: ${fix} (brave_search or perplexity_search, each with its key, or the Exa or Tavily connection from Tools \u2192 Connections). `
    + 'The steps are in the manual: hydraops_docs, page "tools", section "When web search is blocked"; read it if the user wants to be guided. '
    + "A page whose address you already know can still be opened with fetch_url.";
}

/**
 * Reads what DuckDuckGo's HTML endpoint answered. When it suspects automated traffic it
 * answers HTTP 202 with an "anomaly" challenge page instead of results; that page has no
 * result blocks, and used to be reported as "No results found".
 */
export async function readSearchPage(status: number, html: string): Promise<SearchPage> {
  const lower = html.toLowerCase();
  const challenged = lower.includes("anomaly-modal") || lower.includes("anomaly.js") || lower.includes("bots use duckduckgo");
  if (status === 202 || status === 403 || status === 429 || challenged) return { kind: "blocked", status };
  if (status < 200 || status >= 300) return { kind: "http_error", status };

  // A page nested too deep to read safely is one we could not read.
  const $ = await loadHtml(html).catch((e) => { if (e instanceof MarkupTooDeepError) return null; throw e; });
  if (!$) return { kind: "unreadable" };
  const results: { title: string; link: string; snippet: string }[] = [];
  $(".result__body").each((i, el) => {
    if (results.length >= MAX_RESULTS) return;
    const title = $(el).find(".result__title").text().trim();
    const link = $(el).find(".result__a").attr("href");
    const snippet = $(el).find(".result__snippet").text().trim();
    if (title && link) results.push({ title, link, snippet });
  });
  if (results.length) return { kind: "results", results };
  // A real "nothing found" page says so; an empty page that does not is one we could not read.
  return $(".no-results").length > 0 ? { kind: "none" } : { kind: "unreadable" };
}

/** What the model is told for each outcome. */
export function searchPageMessage(page: SearchPage, query: string, searxng: "none" | "failed" = "none"): string {
  const WHAT_NOW = whatNow(searxng);
  switch (page.kind) {
    case "results":
      return JSON.stringify(page.results, null, 2);
    case "none":
      return `No results found for "${query}". Try other words.`;
    case "blocked":
      return `SEARCH BLOCKED: ${ENGINE} refused this request (HTTP ${page.status}) and answered with its CAPTCHA for automated requests, which it does after very few searches in a row. ${NOT_SEARCHED} ${WHAT_NOW}`;
    case "http_error":
      return `SEARCH FAILED: ${ENGINE} answered HTTP ${page.status}. ${NOT_SEARCHED} ${WHAT_NOW}`;
    case "unreadable":
      return `SEARCH FAILED: the results page of ${ENGINE} could not be read (its layout changed, or the request was challenged). ${NOT_SEARCHED} ${WHAT_NOW}`;
  }
}

/** The language the results are asked in: this machine's own, then English. */
function acceptLanguage(): string {
  let locale = "";
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale; } catch { /* none */ }
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) return "en-US,en;q=0.9";
  const lang = locale.split("-")[0];
  if (lang === "en") return locale === "en" ? "en;q=0.9" : `${locale},en;q=0.9`;
  return locale === lang ? `${lang},en;q=0.8` : `${locale},${lang};q=0.9,en;q=0.8`;
}

/**
 * The request a search makes. DuckDuckGo's HTML endpoint answers its challenge page
 * (HTTP 202) to any request that says neither which content it accepts nor in which
 * language, whoever it claims to be; with those two headers it answers with results. So
 * the request carries both, and names HydraOps as what it is instead of a browser: the
 * name alone, since the installed version is nothing a search engine needs to know.
 */
export function searchRequest(query: string): { url: string; headers: Record<string, string> } {
  return {
    url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    headers: {
      "User-Agent": "HydraOps (+https://hydraops.org)",
      "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      "Accept-Language": acceptLanguage(),
    },
  };
}

const apiUrl = () => (process.env.HYDRA_API_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");

/** The user's own SearXNG, when there is one: typed in Tools, or given by the service HydraOps installed. Asked on every call. */
async function searxngUrl(): Promise<string | null> {
  try {
    const r = await fetch(`${apiUrl()}/api/system/web-search`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const d: any = await r.json();
    return typeof d?.searxngUrl === "string" && /^https?:\/\//.test(d.searxngUrl) ? d.searxngUrl.replace(/\/+$/, "") : null;
  } catch { return null; }
}

export type SearxngAnswer =
  | { kind: "results"; results: { title: string; link: string; snippet: string }[] }
  | { kind: "none" }
  /** No results, and these engines did not answer: whether any other did is for `settleUnanswered` to say. */
  | { kind: "unanswered"; engines: string[] }
  | { kind: "failed"; why: string };

/** The engines an instance says did not answer, as short plain names with their reason: "duckduckgo (CAPTCHA)". */
function unansweredEngines(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[^\w .:-]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
  const out: string[] = [];
  for (const e of list) {
    const name = clean(Array.isArray(e) ? e[0] : e, 30);
    const why = clean(Array.isArray(e) ? e[1] : "", 40);
    if (name && !out.some((o) => o === name || o.startsWith(`${name} (`))) out.push(why ? `${name} (${why})` : name);
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Reads what a SearXNG instance answered to /search?format=json. An instance that has not
 * switched JSON on answers 403. One with no results that names engines in `unresponsive_engines`
 * may have searched or not: if every engine it asked is on that list the search did not happen,
 * and if another engine answered there is simply nothing for those words.
 */
export function readSearxngAnswer(status: number, body: string): SearxngAnswer {
  if (status === 403) return { kind: "failed", why: "it answered HTTP 403: its JSON format is not switched on (search.formats in its settings.yml)" };
  if (status === 429) return { kind: "failed", why: "it answered HTTP 429: it is limiting requests" };
  if (status < 200 || status >= 300) return { kind: "failed", why: `it answered HTTP ${status}` };
  let data: any;
  try { data = JSON.parse(body); } catch { return { kind: "failed", why: "its answer was not JSON" }; }
  if (!Array.isArray(data?.results)) return { kind: "failed", why: "its answer had no list of results" };
  const results: { title: string; link: string; snippet: string }[] = [];
  for (const r of data.results) {
    if (results.length >= MAX_RESULTS) break;
    const title = typeof r?.title === "string" ? r.title.trim() : "";
    const link = typeof r?.url === "string" ? r.url : "";
    if (title && /^https?:\/\//.test(link)) results.push({ title, link, snippet: typeof r?.content === "string" ? r.content.trim().slice(0, 500) : "" });
  }
  if (results.length) return { kind: "results", results };
  const engines = unansweredEngines(data.unresponsive_engines);
  return engines.length ? { kind: "unanswered", engines } : { kind: "none" };
}

/**
 * How many web search engines an instance asks for an ordinary search, read from its /config:
 * those switched on that are both "general" and "web". The helpers that also sit in "general"
 * (currency, dictionaries, translators) answer nothing for ordinary words and are not counted.
 * Null when the instance does not say.
 */
export function generalEngineCount(configBody: string): number | null {
  try {
    const engines = JSON.parse(configBody)?.engines;
    if (!Array.isArray(engines)) return null;
    const n = engines.filter((e: any) => e?.enabled === true && Array.isArray(e?.categories) && e.categories.includes("general") && e.categories.includes("web")).length;
    return n > 0 ? n : null;
  } catch { return null; }
}

/**
 * No results and some engines silent: the search happened if the instance asked more engines
 * than the silent ones. When it asked only those, or does not say how many it asks, it did not.
 */
export function settleUnanswered(engines: string[], asked: number | null): SearxngAnswer | { kind: "none"; silent: string[] } {
  if (asked !== null && asked > engines.length) return { kind: "none", silent: engines };
  return { kind: "failed", why: asked === null ? `it found nothing and these of its search engines did not answer: ${engines.join(", ")}` : "none of its search engines answered" };
}

async function askedEngines(base: string): Promise<number | null> {
  try {
    const r = await fetch(`${base}/config`, { headers: { "Accept": "application/json", "User-Agent": "HydraOps (+https://hydraops.org)" }, signal: AbortSignal.timeout(8_000) });
    return r.ok ? generalEngineCount(await r.text()) : null;
  } catch { return null; }
}

async function searchSearxng(base: string, query: string): Promise<SearxngAnswer> {
  try {
    const r = await fetch(`${base}/search?q=${encodeURIComponent(query)}&format=json`, {
      headers: { "Accept": "application/json", "Accept-Language": acceptLanguage(), "User-Agent": "HydraOps (+https://hydraops.org)" },
      signal: AbortSignal.timeout(20_000),
    });
    return readSearxngAnswer(r.status, await r.text());
  } catch (e: any) {
    return { kind: "failed", why: e?.name === "TimeoutError" ? "it did not answer in 20 seconds" : `it could not be reached (${e?.cause?.code ?? e?.message ?? "network error"})` };
  }
}

/**
 * `!dh name` is SearXNG's shortcut for its Docker Hub engine: container images by name, from
 * Docker Hub itself. Any other search engine reads it as words (or, DuckDuckGo, as a jump to
 * another site), so without SearXNG it is not sent anywhere.
 */
export const dockerHubWords = (query: string): string | null => /^\s*!dh\s+(\S.*)$/s.exec(query)?.[1].trim() ?? null;
const DOCKER_HUB_NEEDS_SEARXNG = (words: string, why: string) =>
  `NOT SEARCHED: "!dh" looks in Docker Hub through the user's SearXNG, and ${why}. Search for the image with ordinary words instead (for example "${words.slice(0, 80)} docker image"), or tell the user that SearXNG is installed from Tools → Docker.`;

async function searchWeb(query: string) {
  console.log(`[Tool: WebSearch] Searching for: ${query}`);
  const dockerHub = dockerHubWords(query);
  // The user's SearXNG first. When it fails the search still happens, on DuckDuckGo, and the
  // answer says so: the user set SearXNG up and should hear that it is not the one answering.
  let note = "";
  const base = await searxngUrl();
  if (base) {
    const first = await searchSearxng(base, query);
    // Nothing found and an engine silent: another engine may well have answered "nothing".
    const answer = first.kind === "unanswered" ? settleUnanswered(first.engines, await askedEngines(base)) : first;
    if (answer.kind !== "failed") console.log(`[Tool: WebSearch] SearXNG answered (${answer.kind === "results" ? answer.results.length : 0} results)`);
    if (answer.kind === "results") return JSON.stringify(answer.results, null, 2);
    if (answer.kind === "none") {
      const silent: string[] = "silent" in answer ? (answer.silent as string[]) : [];
      if (!silent.length) return `No results found for "${query}". Try other words.`;
      console.log(`[Tool: WebSearch] no results; silent engines: ${silent.join(", ")}`);
      return `No results found for "${query}". The search did run; of the user's SearXNG engines, ${silent.join(", ")} did not answer and the others found nothing. Try other words, or the same search without operators such as site:.`;
    }
    if (answer.kind !== "failed") return `No results found for "${query}". Try other words.`;
    if (dockerHub) return DOCKER_HUB_NEEDS_SEARXNG(dockerHub, `it did not answer (${answer.why})`);
    console.warn(`[Tool: WebSearch] SearXNG at ${base} failed (${answer.why}); using ${ENGINE}`);
    note = `Note: the user's SearXNG (${base}) was not used: ${answer.why}. This search went to ${ENGINE} instead; tell the user if they ask about the search engine.

`;
  }
  if (dockerHub) return DOCKER_HUB_NEEDS_SEARXNG(dockerHub, "none is installed");
  let status: number, html: string;
  try {
    const request = searchRequest(query);
    const response = await fetch(request.url, { headers: request.headers });
    status = response.status;
    html = await response.text();
  } catch (e: any) {
    console.warn(`[Tool: WebSearch] could not reach ${ENGINE}: ${e?.message ?? e}`);
    return `${note}SEARCH FAILED: could not reach ${ENGINE} (${e?.message ?? "network error"}). ${NOT_SEARCHED} ${whatNow(base ? "failed" : "none")}`;
  }
  const page = await readSearchPage(status, html);
  if (page.kind !== "results" && page.kind !== "none") console.warn(`[Tool: WebSearch] ${page.kind} (HTTP ${status}) for: ${query}`);
  return note + searchPageMessage(page, query, base ? "failed" : "none");
}

export const webSearchTool: HydraTool = {
  name: "web_search",
  risk: { readsExternal: true },
  title: "Web Search",
  description:
    "Search for updated information on the internet when you do not have the answer or need recent data. If it answers SEARCH BLOCKED or SEARCH FAILED, nothing was searched: go on with another search tool if you have one, or else say so; do not treat it as no results. \"!dh name\" searches Docker Hub for container images.",
  schema: z.object({
    query: z.string().describe("The search term or phrase. \"!dh name\" looks for container images in Docker Hub (with the user's SearXNG)."),
  }),
  execute: async ({ query }) => await searchWeb(query),
};
