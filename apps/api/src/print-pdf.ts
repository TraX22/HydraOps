/**
 * print-pdf.ts — a document an agent wrote, printed to a PDF by a browser with no window.
 *
 * `make_pdf` (a tool, in a worker) hands the API a Markdown document and the pictures it
 * names. The API keeps it as a print job behind a one-time ticket, opens the interface's
 * own print page (`/print/<ticket>`, the same Markdown, code and diagram rendering as the
 * chat) in a Chromium-family browser installed on this machine, waits for the page to say
 * it finished drawing, and asks the browser for the PDF.
 *
 * No library: the browser is driven over its debugging pipe (two inherited file handles,
 * NUL-separated JSON), which opens no port on the machine. The browser starts on an empty
 * temporary profile (none of the user's sessions), with name resolution closed for every
 * host but this one, so a document cannot make it fetch anything from the network.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const PRINT_LIMITS = { maxChars: 300_000, maxImages: 60, timeoutMs: 60_000, jobTtlMs: 120_000 } as const;

export interface PrintImage { ref: string; absPath: string }
export interface PrintDoc {
  markdown: string;
  title: string;
  subtitle?: string;
  cover: boolean;
  /** The cover keeps a page of its own even when the text fits one page. */
  coverAlways?: boolean;
  toc: boolean;
  /** The index's heading, in the document's language. */
  tocTitle?: string;
  /** Headings that start a new page. */
  breakBefore?: string[];
  landscape: boolean;
}
export interface PrintJob { doc: PrintDoc; images: PrintImage[]; expires: number }

/** What the print page reports once it finished drawing (see ui/…/views/print). */
export interface PrintReport {
  ready: boolean;
  error?: string;
  diagrams: number;
  diagramsFailed: number;
  images: number;
  imagesFailed: number;
  emojis: number;
  /** False when this machine has no colour emoji font: emojis print as plain glyphs or boxes. */
  colourEmojis: boolean;
  /** Entries of the index (0: none was made) and page breaks the document asked for. */
  tocEntries?: number;
  breaks?: number;
  breakHeads?: number;
  headings?: string[];
  /** The text fits one page: the cover is at its top and there is no index. */
  folded?: boolean;
}

/** Print jobs, each behind a ticket only the browser we start is given. In memory on purpose. */
export function createPrintJobs(now: () => number = Date.now) {
  const jobs = new Map<string, PrintJob>();
  const sweep = () => { for (const [t, j] of jobs) if (j.expires <= now()) jobs.delete(t); };
  return {
    add(doc: PrintDoc, images: PrintImage[]): string {
      sweep();
      const ticket = randomBytes(32).toString("hex");
      jobs.set(ticket, { doc, images, expires: now() + PRINT_LIMITS.jobTtlMs });
      return ticket;
    },
    get(ticket: string): PrintJob | null {
      sweep();
      return /^[0-9a-f]{64}$/.test(ticket) ? jobs.get(ticket) ?? null : null;
    },
    end(ticket: string): void { jobs.delete(ticket); },
    size: () => jobs.size,
  };
}

const WINDOWS_BROWSERS = [
  ["Microsoft", "Edge", "Application", "msedge.exe"],
  ["Google", "Chrome", "Application", "chrome.exe"],
  ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
  ["Chromium", "Application", "chrome.exe"],
];
const MAC_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const LINUX_BROWSERS = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge", "microsoft-edge-stable", "brave-browser"];

/**
 * A Chromium-family browser of this machine. `HYDRA_PDF_BROWSER` names one outright; a value
 * that is not a file there is an answer too (none), not a reason to look elsewhere.
 */
export function findPrintBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string | null {
  const named = env.HYDRA_PDF_BROWSER?.trim();
  if (named) return exists(named) ? named : null;
  if (platform === "win32") {
    const roots = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r);
    for (const parts of WINDOWS_BROWSERS) for (const root of roots) { const p = path.win32.join(root, ...parts); if (exists(p)) return p; }
    return null;
  }
  if (platform === "darwin") return MAC_BROWSERS.find((p) => exists(p)) ?? null;
  const dirs = [...(env.PATH ?? "").split(":").filter(Boolean), "/usr/bin", "/usr/local/bin", "/snap/bin"];
  for (const name of LINUX_BROWSERS) for (const dir of dirs) { const p = path.posix.join(dir, name); if (exists(p)) return p; }
  return null;
}

export const NO_BROWSER_HELP: Record<string, string> = {
  win32: "Install Microsoft Edge, Google Chrome, Brave or Chromium",
  darwin: "Install Google Chrome, Microsoft Edge, Brave or Chromium",
  linux: "Install Chromium or Google Chrome (for example: sudo apt install chromium), and a colour emoji font (fonts-noto-color-emoji)",
};

/**
 * Who prints. The desktop app, when it is here, with its own browser: the same result on every
 * computer, and nothing to install. Without it (HydraOps as a server), a browser of the machine.
 * `HYDRA_PDF_BROWSER` is the user's own choice and is never second-guessed. `fallback`: the
 * machine's browser, for when the app does not answer.
 */
export type PrintEngine = { kind: "app"; fallback: string | null } | { kind: "browser"; path: string } | null;
export function choosePrintEngine(o: { named: boolean; app: boolean; browser: string | null }): PrintEngine {
  if (o.named) return o.browser ? { kind: "browser", path: o.browser } : null;
  if (o.app) return { kind: "app", fallback: o.browser };
  return o.browser ? { kind: "browser", path: o.browser } : null;
}

/** The browser's command line: no window, an empty profile, and no name but this machine's. */
export function printBrowserArgs(profileDir: string, isRoot = false): string[] {
  return [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profileDir}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-default-apps",
    "--disable-background-networking", "--disable-component-update", "--disable-gpu", "--mute-audio", "--hide-scrollbars",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    ...(isRoot ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

/** The debugging protocol over the two pipes: one JSON message per NUL-terminated frame. */
function pipeSession(child: ChildProcess) {
  const out = child.stdio[3] as NodeJS.WritableStream;
  const inp = child.stdio[4] as NodeJS.ReadableStream;
  let nextId = 1;
  let closed: Error | null = null;
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const fail = (e: Error) => { closed = closed ?? e; for (const w of waiting.values()) w.reject(closed); waiting.clear(); };
  let pending: Buffer[] = [];
  inp.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let i = chunk.indexOf(0, start); i !== -1; i = chunk.indexOf(0, start)) {
      pending.push(chunk.subarray(start, i));
      const text = Buffer.concat(pending).toString("utf8");
      pending = [];
      start = i + 1;
      let msg: any;
      try { msg = JSON.parse(text); } catch { continue; }
      const w = typeof msg.id === "number" ? waiting.get(msg.id) : undefined;
      if (!w) continue;
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(String(msg.error.message ?? "browser error"))); else w.resolve(msg.result);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  inp.on("error", () => fail(new Error("the browser closed")));
  inp.on("close", () => fail(new Error("the browser closed")));
  (out as any).on?.("error", () => fail(new Error("the browser closed")));
  child.on("error", (e) => fail(new Error(`the browser did not start: ${e.message}`)));
  child.on("exit", () => fail(new Error("the browser closed")));
  return {
    send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
      if (closed) return Promise.reject(closed);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
      });
    },
  };
}

export interface PrintResult { pdf: Buffer; report: PrintReport }

/**
 * Opens `url` in the browser, waits for the page's own report (`window.__hydraPrint`) and
 * returns the PDF. The page sets the paper (size, margins, page numbers) with its styles.
 */
export async function printToPdf(browser: string, url: string, opts: { timeoutMs?: number; landscape?: boolean } = {}): Promise<PrintResult> {
  const timeoutMs = opts.timeoutMs ?? PRINT_LIMITS.timeoutMs;
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "hydraops-print-"));
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const child = spawn(browser, printBrowserArgs(profileDir, isRoot), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
  const deadline = Date.now() + timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); });
  try {
    const cdp = pipeSession(child);
    const work = (async (): Promise<PrintResult> => {
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Page.navigate", { url }, sessionId);
      let report: PrintReport | null = null;
      while (Date.now() < deadline) {
        const r = await cdp.send("Runtime.evaluate", { expression: "JSON.stringify(window.__hydraPrint || null)", returnByValue: true }, sessionId).catch(() => null);
        try { report = JSON.parse(r?.result?.value ?? "null"); } catch { report = null; }
        if (report?.ready || report?.error) break;
        await new Promise((res) => setTimeout(res, 150));
      }
      if (!report) throw new Error("timeout");
      if (report.error) throw new Error(`the print page failed: ${String(report.error).slice(0, 300)}`);
      const printed = await cdp.send("Page.printToPDF", {
        printBackground: true, preferCSSPageSize: true, landscape: !!opts.landscape, displayHeaderFooter: false,
        generateTaggedPDF: true, generateDocumentOutline: true,
      }, sessionId);
      cdp.send("Browser.close").catch(() => {});
      return { pdf: Buffer.from(String(printed.data ?? ""), "base64"), report };
    })();
    return await Promise.race([work, timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
    // Our own child, by its handle: a browser the user has open is another process.
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((res) => child.once("exit", () => res()));
      await Promise.race([gone, new Promise((res) => setTimeout(res, 1500))]);
      if (child.exitCode === null && child.signalCode === null) { child.kill(); await Promise.race([gone, new Promise((res) => setTimeout(res, 3000))]); }
    }
    for (let i = 0; i < 5; i++) {
      const ok = await rm(profileDir, { recursive: true, force: true }).then(() => true, () => false);
      if (ok) break;
      await new Promise((res) => setTimeout(res, 300));
    }
  }
}

/** One document at a time: a browser per document, and a second one waits its turn. */
export function createPrintQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job);
    tail = run.catch(() => {});
    return run;
  };
}
