import { z } from "zod";
import { HydraTool } from "../../types.js";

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
const WHAT_NOW =
  "Use another search tool if you have one, open a page you already know with fetch_url, or tell the user that web search is not working right now.";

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

  const cheerio = await import("cheerio");
  const $ = cheerio.load(html);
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
export function searchPageMessage(page: SearchPage, query: string): string {
  switch (page.kind) {
    case "results":
      return JSON.stringify(page.results, null, 2);
    case "none":
      return `No results found for "${query}". Try other words.`;
    case "blocked":
      return `SEARCH BLOCKED: ${ENGINE} refused this request (HTTP ${page.status}): it is rate-limiting this connection, which happens after many searches in a few minutes and usually lasts a minute or two. ${NOT_SEARCHED} ${WHAT_NOW}`;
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
 * the request carries both, and names HydraOps as what it is instead of a browser.
 */
export function searchRequest(query: string, version = process.env.HYDRA_APP_VERSION?.trim()): { url: string; headers: Record<string, string> } {
  return {
    url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    headers: {
      "User-Agent": `HydraOps${version && /^[\w.-]{1,30}$/.test(version) ? "/" + version : ""} (+https://hydraops.org)`,
      "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      "Accept-Language": acceptLanguage(),
    },
  };
}

async function searchWeb(query: string) {
  console.log(`[Tool: WebSearch] Searching for: ${query}`);
  let status: number, html: string;
  try {
    const request = searchRequest(query);
    const response = await fetch(request.url, { headers: request.headers });
    status = response.status;
    html = await response.text();
  } catch (e: any) {
    console.warn(`[Tool: WebSearch] could not reach ${ENGINE}: ${e?.message ?? e}`);
    return `SEARCH FAILED: could not reach ${ENGINE} (${e?.message ?? "network error"}). ${NOT_SEARCHED} ${WHAT_NOW}`;
  }
  const page = await readSearchPage(status, html);
  if (page.kind !== "results" && page.kind !== "none") console.warn(`[Tool: WebSearch] ${page.kind} (HTTP ${status}) for: ${query}`);
  return searchPageMessage(page, query);
}

export const webSearchTool: HydraTool = {
  name: "web_search",
  risk: { readsExternal: true },
  title: "Web Search",
  description:
    "Search for updated information on the internet when you do not have the answer or need recent data. If it answers SEARCH BLOCKED or SEARCH FAILED, nothing was searched: say so, do not treat it as no results.",
  schema: z.object({
    query: z.string().describe("The search term or phrase"),
  }),
  execute: async ({ query }) => await searchWeb(query),
};
