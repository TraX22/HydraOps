import net from "node:net";
import { Agent } from "undici";
import { z } from "zod";
import { HydraTool } from "../../types.js";
import { assertPublicUrl } from "../../guard.js";
import { loadHtml, loadXml } from "../../markup-depth.js";
import { BodyTooLargeError, readTextCapped } from "../../capped-body.js";
import { markdownInPieces } from "../../markdown-pieces.js";
import { dropSiteFrame, menuNotice, menuWasThePage } from "./page-parts.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";

// The registry's vault keeps the whole page and digests it for the model (see
// ../../vault.ts); this only stops a runaway page from being read to the end.
const MAX_OUTPUT = 200_000;

// What is downloaded of one address. A page of text is far below it; past it the download is
// cancelled, whatever size the server declared.
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

const MAX_HOPS = 10;

interface JarCookie { name: string; value: string; host: string; path: string; expires: number | null }

/**
 * The cookies one request collects while it follows redirects. Some sites only serve the
 * page on the second pass: developer.android.com tries a silent Google sign-in, sets a
 * cookie saying it tried, and sends the reader back; without the cookie that loop never
 * ends. The jar lives for one fetch_url call and is thrown away: nothing is kept between
 * calls or tasks.
 *
 * It is narrower than a browser's on purpose. Every cookie is host-only (a Domain=
 * attribute is ignored), so one site can never plant or read a cookie for another, and
 * no public-suffix list is needed. Cookies are taken and sent over https only, so none
 * travels in clear text or crosses a scheme downgrade.
 */
export class RequestCookieJar {
  private cookies: JarCookie[] = [];

  /** Takes the Set-Cookie headers of an answer from `url`. */
  store(url: string, setCookies: string[]): void {
    const u = new URL(url);
    if (u.protocol !== "https:") return;
    const host = u.hostname.toLowerCase();
    for (const line of setCookies) {
      const [pair, ...attrs] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      const dir = u.pathname.replace(/\/[^/]*$/, "");
      let path = dir.startsWith("/") && dir ? dir : "/";
      let expires: number | null = null;
      for (const a of attrs) {
        const [k, ...rest] = a.split("=");
        const key = k.trim().toLowerCase();
        const v = rest.join("=").trim();
        if (key === "path" && v.startsWith("/")) path = v;
        else if (key === "max-age" && /^-?\d+$/.test(v)) expires = Date.now() + Number(v) * 1000;
        else if (key === "expires" && expires === null) { const t = Date.parse(v); if (!Number.isNaN(t)) expires = t; }
      }
      this.cookies = this.cookies.filter((c) => !(c.name === name && c.host === host && c.path === path));
      if (expires === null || expires > Date.now()) this.cookies.push({ name, value, host, path, expires });
    }
  }

  /** The Cookie header for a request to `url`, or undefined when no cookie applies. */
  header(url: string): string | undefined {
    const u = new URL(url);
    if (u.protocol !== "https:") return undefined;
    const host = u.hostname.toLowerCase();
    const now = Date.now();
    const sent = this.cookies.filter((c) =>
      (c.expires === null || c.expires > now) &&
      host === c.host &&
      (u.pathname === c.path || u.pathname.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`)));
    return sent.length ? sent.map((c) => `${c.name}=${c.value}`).join("; ") : undefined;
  }
}

// Redirecciones seguidas a mano para poder validar CADA salto contra el guard
// SSRF — un redirect a 127.0.0.1/red privada no debe colarse.
async function fetchText(url: string, timeoutMs: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const jar = new RequestCookieJar();
  try {
    let current = url;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      // La IP la fija el guard tras validarla; el dispatcher obliga a conectar a
      // ESA dirección (conservando el host para SNI/certificado) en vez de
      // re-resolver el DNS — cierra el rebinding TOCTOU. Un Agent por salto para
      // que cada IP fijada sea la de su host.
      const pinnedIp = await assertPublicUrl(current);
      const dispatcher = new Agent({
        connect: {
          lookup: (_hostname, _opts, cb) =>
            cb(null, [{ address: pinnedIp, family: net.isIPv6(pinnedIp) ? 6 : 4 }]),
        },
      });
      let response;
      try {
        const cookie = jar.header(current);
        response = await fetch(current, {
          headers: { "User-Agent": UA, ...(cookie ? { Cookie: cookie } : {}) },
          signal: ctrl.signal,
          redirect: "manual",
          // @ts-expect-error dispatcher es opción de undici, no está en los tipos DOM
          dispatcher,
        });
      } finally {
        dispatcher.close().catch(() => { /* ignore */ });
      }
      jar.store(current, response.headers.getSetCookie?.() ?? []);
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        response.body?.cancel().catch(() => { /* ignore */ });
        current = new URL(location, current).href;
        continue;
      }
      const body = await readTextCapped(response, MAX_DOWNLOAD_BYTES);
      return { ok: response.ok, status: response.status, body, contentType: response.headers.get("content-type") ?? "" };
    }
    throw new Error(`Too many redirects (more than ${MAX_HOPS})`);
  } finally {
    clearTimeout(timer);
  }
}

function looksLikeFeed(body: string, contentType: string): boolean {
  return /rss|atom|xml/i.test(contentType) || /<(rss|feed)[\s>]/i.test(body.slice(0, 2000));
}

// RSS 2.0 (<item>) and Atom (<entry>) → markdown list with title, date, link, summary.
async function feedToMarkdown(xml: string): Promise<string | null> {
  const $ = await loadXml(xml);
  const items = $("item, entry").toArray().slice(0, 12);
  if (items.length === 0) return null;
  const feedTitle = $("channel > title, feed > title").first().text().trim();
  const lines = items.map((el) => {
    const $el = $(el);
    const title = $el.find("title").first().text().trim();
    const linkEl = $el.find("link").first();
    const link = (linkEl.attr("href") || linkEl.text()).trim();
    const date = $el.find("pubDate, published, updated").first().text().trim();
    const desc = $el
      .find("description, summary")
      .first()
      .text()
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    return `- **${title}**${date ? ` (${date})` : ""}${link ? `\n  ${link}` : ""}${desc ? `\n  ${desc}` : ""}`;
  });
  return `# ${feedTitle || "Feed"}\n\n${lines.join("\n")}`;
}

// Feed URLs: declared <link rel="alternate" type="...rss/atom..."> first, then common paths.
function feedCandidates($: any, pageUrl: string): string[] {
  const urls: string[] = [];
  $('link[rel="alternate"]').each((_: number, el: any) => {
    const type = ($(el).attr("type") || "").toLowerCase();
    const href = $(el).attr("href");
    if (href && /rss|atom|xml/.test(type)) {
      try {
        urls.push(new URL(href, pageUrl).href);
      } catch { /* href inválido */ }
    }
  });
  const u = new URL(pageUrl);
  const base = u.href.endsWith("/") ? u.href : u.href + "/";
  urls.push(
    new URL("feed", base).href,
    new URL("rss.xml", base).href,
    `${u.origin}/feed`,
    `${u.origin}/rss.xml`,
    `${u.origin}/atom.xml`,
    `${u.origin}/index.xml`,
  );
  if (!u.hostname.startsWith("blog.")) {
    const apex = u.hostname.split(".").slice(-2).join(".");
    urls.push(`https://blog.${apex}/feed`, `https://blog.${apex}/rss.xml`);
  }
  return [...new Set(urls)].filter((c) => c !== pageUrl);
}

async function tryFeeds(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates.slice(0, 8)) {
    try {
      const r = await fetchText(candidate, 8000);
      if (!r.ok || !looksLikeFeed(r.body, r.contentType)) continue;
      const md = await feedToMarkdown(r.body);
      if (md) {
        console.log(`[Tool: FetchURL] Using RSS/Atom feed: ${candidate}`);
        return md;
      }
    } catch { /* siguiente candidato */ }
  }
  return null;
}

async function scrapeWeb(url: string, navigation = false) {
  try {
    const TurndownService = (await import("turndown")).default;
    console.log(`[Tool: FetchURL] Reading: ${url}${navigation ? " (with its navigation menu)" : ""}`);
    let response = await fetchText(url, 20000);

    if (response.status === 404 && !url.endsWith("/")) {
      console.log(`[Tool: FetchURL] 404 detected, retrying with trailing slash: ${url}/`);
      response = await fetchText(url + "/", 20000);
    }

    if (!response.ok) {
      // Anti-bot walls / rate limits (Cloudflare & friends). The page is
      // blocked, but the site's RSS feed almost never is — feeds are meant to
      // be consumed by readers. The blocked body rarely declares
      // <link rel="alternate">, so this mostly rides on the common-path
      // candidates (/feed, /rss.xml, …).
      if ([401, 403, 429, 503].includes(response.status)) {
        console.log(`[Tool: FetchURL] Got ${response.status} (bot protection?). Trying feeds...`);
        // A refusal page too deep to read still leaves the common feed addresses to try.
        const $blocked = await loadHtml(response.body || "").catch(() => loadHtml(""));
        const feedMd = await tryFeeds(feedCandidates($blocked, url));
        if (feedMd) {
          return (
            `⚠️ La página respondió ${response.status} (protección anti-bot o límite de peticiones). ` +
            `En su lugar se leyó el feed RSS del sitio:\n\n${feedMd}`
          ).slice(0, MAX_OUTPUT);
        }
      }
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    // La URL ya es un feed RSS/Atom → devolverlo formateado, no como HTML.
    if (looksLikeFeed(response.body, response.contentType)) {
      const feedMd = await feedToMarkdown(response.body);
      if (feedMd) return feedMd.slice(0, MAX_OUTPUT);
    }

    const html = response.body;
    const $ = await loadHtml(html);
    const candidates = feedCandidates($, url);

    $("script, style, ads, iframe, .ads, .sidebar").remove();
    // The site's menu, banner and footer go; what the content itself has of them stays.
    const parts = dropSiteFrame($, { navigation });
    const lead = parts.title ? `# ${parts.title}\n\n` : "";
    const notice = menuWasThePage(parts) ? menuNotice(parts) : "";
    if (notice) console.log(`[Tool: FetchURL] The menu was most of the page (${parts.menu.links} links left out); the result says so.`);

    const turndown = new TurndownService();
    // A piece at a time, and no further than what is returned: see ../../markdown-pieces.ts.
    const markdown =
      lead +
      markdownInPieces(
        $.root()[0] as any,
        { serialize: (nodes) => $.html($(nodes as any)), convert: (piece) => turndown.turndown(piece) },
        MAX_OUTPUT,
      );

    // HTML enorme pero casi sin texto extraíble → página renderizada con JavaScript;
    // el HTML estático puede mostrar contenido viejo pre-renderizado. Buscar un feed.
    // A page that is short because its menu was left out is an index, not a JavaScript page.
    const jsRendered = !notice && markdown.length < 3000 && html.length > 20 * markdown.length;
    if (jsRendered) {
      console.log(`[Tool: FetchURL] Page looks JS-rendered (${html.length} B html → ${markdown.length} B text). Trying feeds...`);
      const feedMd = await tryFeeds(candidates);
      if (feedMd) {
        return (
          `⚠️ Esta página se renderiza con JavaScript y su HTML estático está desactualizado. ` +
          `En su lugar se leyó el feed RSS del sitio (contenido real y actual):\n\n${feedMd}`
        ).slice(0, MAX_OUTPUT);
      }
      return (
        markdown.slice(0, MAX_OUTPUT - 400) +
        `\n\n⚠️ AVISO: esta página se renderiza con JavaScript y el contenido extraído puede estar ` +
        `incompleto o DESACTUALIZADO. No lo presentes como "lo último" sin advertirlo. ` +
        `Si necesitas contenido actual, usa web_search.`
      );
    }

    return markdown.slice(0, MAX_OUTPUT - notice.length) + notice;
  } catch (e: any) {
    if (e instanceof BodyTooLargeError) return `Error reading URL: ${e.message}. It is probably a file to download, not a page to read.`;
    return `Error reading URL: ${e.message}`;
  }
}

export const fetchUrlTool: HydraTool = {
  name: "fetch_url",
  risk: { readsExternal: true },
  title: "Fetch URL",
  description:
    "Extracts the content of a specific web page (blog, article, documentation) and returns it in Markdown format. Also reads RSS/Atom feeds, and falls back to the site's feed when the page is JavaScript-rendered.",
  schema: z.object({
    url: z.string().url().describe("The full URL of the site to read"),
    navigation: z
      .boolean()
      .optional()
      .describe("Also return the site's navigation menu, which is left out by default. Only for a page whose list of links is what you need."),
  }),
  execute: async ({ url, navigation }) => await scrapeWeb(url, navigation === true),
};
