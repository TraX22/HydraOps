/**
 * addon-page.ts — a page of an add-on's own.
 *
 * An add-on can bring a page (`ui/index.html`, with its CSS and JavaScript) and declare it in
 * `addon.json`:
 *
 *   "page": { "title": "Notes board" }
 *
 * HydraOps shows it inside the app, in a frame that runs apart from everything else:
 *
 *   - The frame is sandboxed with scripts only (no same-origin): the page has an origin of its
 *     own, empty, so it reaches neither the user's session nor the app around it. The API
 *     refuses any request from it (see sameSiteOnly in the API).
 *   - It is served with a Content-Security-Policy that lets it load only its own files and
 *     connect nowhere (`connect-src 'none'`): no fetch, no WebSocket, no beacon.
 *   - It can still send its own frame to another address (no policy stops a frame's own
 *     navigation). The helper tells the app as the page goes, and a second load of the frame
 *     tells it too: the app closes the frame and passes nothing more. What such a page could
 *     carry away is what its own tools returned to it, which the add-on's code has already.
 *   - It talks to HydraOps only through postMessage, with the helper below (`hydra.call`), and
 *     only to call the add-on's own tools. A tool that acts is confirmed by HydraOps, outside
 *     the frame, with the arguments shown, so the page can neither draw nor press that
 *     confirmation.
 *
 * Its files are served under a ticket the API hands out to the app (a random string, valid for
 * hours): a sandboxed frame sends no cookie, so on the network the session cannot be what lets
 * its CSS and JavaScript load.
 *
 * No I/O here: the manifest reader, the installer and the API ask this module.
 */

export interface AddonPage {
  /** The page's title, on its button and over it. */
  title: string;
}

/** Where an add-on keeps its page: `ui/`, with `ui/index.html` as the entry. */
export const ADDON_PAGE_DIR = 'ui';
export const ADDON_PAGE_ENTRY = 'index.html';
/** The helper every page may load, served by HydraOps next to the page's own files. */
export const ADDON_PAGE_HELPER = '_hydra.js';

/** What a page may bring under `ui/`, and how it is served. */
export const ADDON_PAGE_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};
/** Extensions only a page brings: allowed under `ui/`, nowhere else. */
export const ADDON_PAGE_ONLY_EXTENSIONS = new Set(['.html', '.css', '.svg']);

export const ADDON_PAGE_LIMITS = {
  /** Calls of one page in flight at once. */
  callsInFlight: 4,
  /** The arguments of one call, as JSON. */
  argsChars: 20_000,
  /** How long a ticket lets a page's files load. */
  ticketHours: 12,
};

/** Reads the `page` of an `addon.json`. */
export function parseAddonPage(raw: unknown): { page: AddonPage | null } | { error: string } {
  if (raw === undefined) return { page: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '"page" must be an object with its "title"' };
  const title = typeof (raw as any).title === 'string' ? (raw as any).title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!title) return { error: 'page.title is the page\'s name, and it is missing' };
  return { page: { title } };
}

/**
 * The policy a page's files are served with. `host` is the Host the request came to, and the
 * sources name the page's own path on it: with the scheme left out, a source matches the
 * scheme the page was served with (http on the computer, https behind a proxy).
 */
export function addonPageCsp(host: string, folder: string, ticket: string): string {
  const own = `${host}/addon-pages/${folder}/${ticket}/`;
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${own}`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data:`,
    `font-src ${own}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${host}`,
  ].join('; ');
}

/** A page's file, by its path under `ui/`: the content type it is served as, or null when it is not one a page serves. */
export function addonPageFileType(rel: string): string | null {
  if (typeof rel !== 'string' || !rel || rel.length > 200 || rel.includes('\\') || rel.startsWith('/')) return null;
  const parts = rel.split('/');
  if (parts.length > 3 || parts.some((s) => !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(s) || s.includes('..'))) return null;
  const dot = rel.lastIndexOf('.');
  return dot > 0 ? ADDON_PAGE_TYPES[rel.slice(dot).toLowerCase()] ?? null : null;
}

/**
 * The helper a page loads with `<script src="_hydra.js"></script>`:
 *
 *   const r = await hydra.call("notes_list", { query: "tea" });  // { ok, text, files }
 *   hydra.theme                                                 // "light" | "dark"
 *   hydra.onTheme((t) => ...)
 *
 * `call` rejects with an Error when HydraOps refuses the call or the user cancels it.
 */
export const ADDON_PAGE_HELPER_JS = `(() => {
  "use strict";
  const pending = new Map();
  const themeListeners = [];
  let next = 0;
  let theme = "light";
  let themeKnown = false;
  // HydraOps gives this page a key when it says it is ready; every call carries it. Calls made
  // before that wait for it.
  let key = "";
  const waiting = [];
  const send = (msg) => parent.postMessage({ ...msg, key }, "*");
  const hydra = {
    get theme() { return theme; },
    call(tool, args) {
      return new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject });
        const msg = { hydra: 1, op: "call", id, tool: String(tool), args: args === undefined ? {} : args };
        if (key) send(msg); else waiting.push(msg);
      });
    },
    // Called at once with the theme when HydraOps already said it, then on every change.
    onTheme(cb) { if (typeof cb !== "function") return; themeListeners.push(cb); if (themeKnown) { try { cb(theme); } catch {} } },
  };
  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || m.hydra !== 1) return;
    if (m.op === "result" && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(String(m.error)));
      else p.resolve({ ok: !!m.ok, text: String(m.text ?? ""), files: Array.isArray(m.files) ? m.files : [] });
    } else if (m.op === "hello" && !key && typeof m.key === "string") {
      key = m.key;
      setTheme(m.theme);
      for (const msg of waiting.splice(0)) send(msg);
    } else if (m.op === "theme") {
      setTheme(m.theme);
    }
  });
  function setTheme(t) {
    if (t !== "light" && t !== "dark") return;
    theme = t;
    themeKnown = true;
    document.documentElement.dataset.theme = t;
    for (const cb of themeListeners) { try { cb(t); } catch {} }
  }
  // The page is going (closed, reloaded or sent elsewhere): HydraOps stops talking to the frame.
  addEventListener("pagehide", () => parent.postMessage({ hydra: 1, op: "leaving" }, "*"));
  Object.freeze(hydra);
  Object.defineProperty(window, "hydra", { value: hydra });
  parent.postMessage({ hydra: 1, op: "ready" }, "*");
})();
`;
