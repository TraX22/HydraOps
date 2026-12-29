/**
 * print-pdf.js — the desktop app prints a document to PDF with its own browser.
 *
 * `make_pdf` draws a document on the interface's print page and prints that page. Where
 * HydraOps runs without a window, the API starts a browser of the machine for it (see
 * print-pdf.ts in apps/api). Here the app is a browser already: the API asks the shell over
 * the bridge (browser-bridge.js), and the shell loads the same page in a window that is
 * never shown and prints it. No browser has to be installed.
 *
 * The page draws what an agent wrote, so the window is given nothing: a session of its own
 * that lives in memory (no cookie or storage of the app or of the browser panel), no
 * preload, no permission, no other window, no navigation, and no address but the API of this
 * machine that sent the job.
 */
const { randomUUID } = require("node:crypto");

const PRINT_TIMEOUT_MS = 60_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The print page of this machine's API and nothing else: `http://127.0.0.1:<port>/print/<ticket>`,
 * on the port the shell itself talks to. Returns the page's origin, or null.
 */
function printOrigin(url, apiBase) {
  let page, api;
  try { page = new URL(String(url)); api = new URL(String(apiBase)); } catch { return null; }
  if (page.protocol !== "http:" || page.hostname !== "127.0.0.1" || page.username || page.password || page.search || page.hash) return null;
  if (api.protocol !== "http:" || !LOOPBACK.has(api.hostname) || !api.port || page.port !== api.port) return null;
  return /^\/print\/[0-9a-f]{64}$/.test(page.pathname) ? page.origin : null;
}

/** What the print window may load: its own origin, and what a page carries inside itself. */
function printRequestAllowed(url, origin) {
  const u = String(url);
  return u.startsWith(`${origin}/`) || u.startsWith("data:") || u.startsWith("blob:") || u === "about:blank";
}

/**
 * Loads the page, waits for its own report (`window.__hydraPrint`, as the windowless
 * browser of apps/api does) and returns the PDF with that report. The page sets the paper
 * with its styles.
 */
async function printPage({ url, landscape }, { apiBase, timeoutMs = PRINT_TIMEOUT_MS } = {}) {
  const origin = printOrigin(url, apiBase);
  if (!origin) throw Object.assign(new Error("not a print page of this installation"), { code: "bad_url" });
  const { BrowserWindow, session } = require("electron");
  const ses = session.fromPartition(`hydraops-print-${randomUUID()}`);
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (e) => e.preventDefault());
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !printRequestAllowed(details.url, origin) }));
  const win = new BrowserWindow({
    show: false, width: 1000, height: 1400, skipTaskbar: true, focusable: false,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, spellcheck: false },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.setAudioMuted(true);
  // One clock for the whole job, loading and printing included: a page that hangs the
  // renderer answers nothing, and only this ends it.
  let timer;
  const timedOut = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "timeout" })), timeoutMs); });
  const gone = new Promise((_, reject) => wc.once("render-process-gone", (_e, d) => reject(new Error(`the print page stopped (${d && d.reason})`))));
  const deadline = Date.now() + timeoutMs;
  const work = (async () => {
    // No name is looked up for this session: every address but this machine's goes to a
    // proxy that is not there, as the windowless browser of apps/api resolves none.
    await ses.setProxy({ proxyRules: "http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9", proxyBypassRules: "127.0.0.1" });
    await wc.loadURL(url);
    let report = null;
    while (Date.now() < deadline) {
      const text = await wc.executeJavaScript("JSON.stringify(window.__hydraPrint || null)", false).catch(() => "null");
      try { report = JSON.parse(text); } catch { report = null; }
      if (report && (report.ready || report.error)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!report || !(report.ready || report.error)) throw Object.assign(new Error("timeout"), { code: "timeout" });
    if (report.error) throw new Error(`the print page failed: ${String(report.error).slice(0, 300)}`);
    const pdf = await wc.printToPDF({
      printBackground: true, preferCSSPageSize: true, landscape: !!landscape, displayHeaderFooter: false,
      generateTaggedPDF: true, generateDocumentOutline: true,
    });
    return { pdf, report };
  })();
  work.catch(() => {});
  gone.catch(() => {});
  try {
    return await Promise.race([work, timedOut, gone]);
  } finally {
    clearTimeout(timer);
    // A renderer that is still busy does not go away with its window.
    try { if (!wc.isDestroyed()) wc.forcefullyCrashRenderer(); } catch {}
    if (!win.isDestroyed()) win.destroy();
    ses.clearStorageData().catch(() => {});
  }
}

module.exports = { printPage, printOrigin, printRequestAllowed, PRINT_TIMEOUT_MS };
