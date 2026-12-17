/**
 * gwscli.ts — Google's own command-line tool for Workspace, for the files that do not fit in
 * a request to its Drive MCP server.
 *
 * It goes through the same server, uploading in pieces and saving straight to disk. Google does
 * not say under which licence the program may be handed on, so it does not come with HydraOps:
 * the user installs it from the Drive card, from Google's address. It is kept next to the key
 * store, out of the folders the agents' file tools reach, and runs only while it is, byte for
 * byte, what was installed. On Windows it is also checked to be signed by Google; for Linux
 * Google publishes nothing to check it against.
 *
 * It is given one account's access token, in its environment and never as an argument, and a
 * home of its own that is deleted after every run (it writes a log each time, and hangs when it
 * has no folder for it). Nothing of the user's own gwscli, if there is one, is used or touched.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, readdirSync, rmSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { keyStoreDir, readStore, writeStore } from "@hydraops/config";
import { GoogleMcpError, type GoogleAnswer, type GoogleQuestion } from "./google-mcp.js";

export class DriveParamError extends Error { constructor(public code: string, message: string) { super(message); } }

/** The largest file it is used for. */
export const LARGE_MAX_BYTES = 1024 * 1024 * 1024;
/** How long one transfer may take: a task has 25 minutes in all. */
export const TRANSFER_MAX_MS = 20 * 60_000;
/** What is left free on the disk, whatever a transfer needs. */
const DISK_MARGIN = 512 * 1024 * 1024;
const PROGRAM_MAX_BYTES = 100 * 1024 * 1024;
const AT_ONCE = 2;

const HOME = path.join(keyStoreDir, "gwscli");
const PROGRAM = path.join(HOME, process.platform === "win32" ? "gwscli.exe" : "gwscli");
const RECORD = path.join(keyStoreDir, "gwscli.json");
const SOURCES: Record<string, string> = {
  "win32-x64": "windows/gwscli.exe", "win32-arm64": "windows_arm64/gwscli.exe", "linux-x64": "linux/gwscli", "linux-arm64": "linux_arm64/gwscli",
};
const sourcePath = SOURCES[`${process.platform}-${process.arch}`];
const SOURCE = sourcePath ? `https://dl.google.com/workspace-cli/${sourcePath}` : undefined;

interface Installed { version: string; sha256: string; size: number; published: string; installedAt: string }
export interface GwscliStatus { supported: boolean; source?: string; signed: boolean; maxBytes: number; installed?: Installed; working?: "install" | "remove" }

/** For tests: a program that stands in for Google's, as the command that starts it. */
let standIn: string[] | null = null;
export function useStandIn(command: string[] | null): void { standIn = command; }

const installed = async (): Promise<Installed | null> => {
  if (standIn) return { version: "stand-in", sha256: "", size: 0, published: "", installedAt: "" };
  const rec = await readStore<Installed>(RECORD).catch(() => null);
  return rec && typeof rec.sha256 === "string" && (await stat(PROGRAM).catch(() => null))?.isFile() ? rec : null;
};
let working: "install" | "remove" | undefined;
export async function gwscliStatus(): Promise<GwscliStatus> {
  const rec = await installed();
  return { supported: !!SOURCE, ...(SOURCE ? { source: SOURCE } : {}), signed: process.platform === "win32", maxBytes: LARGE_MAX_BYTES, ...(rec ? { installed: rec } : {}), ...(working ? { working } : {}) };
}

// ─── Installing ─────────────────────────────────────────────────────────────

const fail = (message: string, code = "gwscli_failed") => new DriveParamError(code, message);
const need = (): string => { if (!SOURCE) throw fail("Google publishes no gwscli that HydraOps can use on this system.", "gwscli_unsupported"); return SOURCE; };
/** One publication of the program, as the headers of its address tell it: there is no version there. */
const publishedOf = (h: Headers): string => `${h.get("last-modified") ?? ""}|${h.get("content-length") ?? ""}`;
/** As it is: sent compressed, its length would be another one. */
const AS_IS = { "accept-encoding": "identity" };

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Whether Windows takes the file's signature as good and as Google's. */
function signedByGoogle(file: string): Promise<boolean> {
  const root = process.env.SystemRoot || "C:\\Windows";
  const script = "$s = Get-AuthenticodeSignature -LiteralPath $env:HYDRA_FILE; [Console]::Out.Write([string]$s.Status + '|' + $s.SignerCertificate.Subject)";
  return new Promise((resolve) => {
    // A clean environment: the module path of another PowerShell keeps this one from finding the command.
    execFile(path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: { SystemRoot: root, HYDRA_FILE: file }, windowsHide: true, timeout: 60_000 },
      (e, out) => resolve(!e && /^Valid\|CN=Google LLC, O=Google LLC, /.test(String(out))));
  });
}

/** Whether Google has published another one since the one installed. */
export async function updateAvailable(): Promise<boolean> {
  const rec = await installed();
  if (!rec) return false;
  const r = await fetch(need(), { method: "HEAD", headers: AS_IS, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!r?.ok) throw fail("Google's download address did not answer; try again later.");
  return publishedOf(r.headers) !== rec.published;
}

async function exclusive<T>(what: "install" | "remove", run: () => Promise<T>): Promise<T> {
  if (working) throw fail("gwscli is already being installed or removed.", "gwscli_busy");
  if (busy || waiting.length) throw fail("A file is being transferred with gwscli; try again when it is done.", "gwscli_busy");
  working = what;
  try { return await run(); } finally { working = undefined; }
}

/** Downloads the program from Google, checks it and puts it in place. The one before it stays until the new one has passed. */
export const install = (): Promise<void> => exclusive("install", async () => {
  const source = need();
  await mkdir(HOME, { recursive: true });
  const fresh = path.join(HOME, `new-${randomBytes(6).toString("hex")}${process.platform === "win32" ? ".exe" : ""}`);
  try {
    const r = await fetch(source, { headers: AS_IS, signal: AbortSignal.timeout(5 * 60_000) }).catch((e) => { throw fail(`gwscli could not be downloaded from Google (${e?.cause?.code ?? e?.message ?? e}).`); });
    if (!r.ok || !r.body) throw fail(`gwscli could not be downloaded: Google answered ${r.status}.`);
    let size = 0;
    const capped = new Transform({ transform(chunk, _enc, done) { size += chunk.length; done(size > PROGRAM_MAX_BYTES ? fail("What Google's address gave is too large to be gwscli.") : null, chunk); } });
    try { await pipeline(Readable.fromWeb(r.body as any), capped, createWriteStream(fresh, { mode: 0o700 })); }
    catch (e: any) { throw e instanceof DriveParamError ? e : fail(`gwscli could not be downloaded or saved (${e?.cause?.code ?? e?.code ?? e?.message ?? e}).`); }
    const expected = r.headers.get("content-encoding") ? 0 : Number(r.headers.get("content-length"));
    if (expected && expected !== size) throw fail("The download of gwscli was cut short; try again.");
    if (process.platform === "win32") {
      if (!(await signedByGoogle(fresh))) throw fail("What was downloaded does not carry Google's signature, so it was not installed.", "gwscli_not_signed");
    } else await chmod(fresh, 0o700);
    // The road that keeps the token out of the command line is not in the first versions.
    if (!(await readFile(fresh)).includes("GWSCLI_OAUTH_TOKEN")) throw fail("That version of gwscli cannot be given an account safely, so it was not installed.", "gwscli_too_old");
    const version = /version\s+(\d+(?:\.\d+){1,3})/.exec((await run([fresh], ["version"], { timeoutMs: 30_000 })).out)?.[1];
    if (!version) throw fail("The program downloaded does not run on this system.");
    // Google says its commands may change: the options used here must be there.
    for (const [command, options] of Object.entries(USED)) {
      const help = (await run([fresh], ["drive", command, "--help"], { timeoutMs: 30_000 })).out;
      const missing = options.filter((o) => !new RegExp(`--${o}\\b`).test(help));
      if (missing.length) throw fail(`gwscli ${version} no longer has what HydraOps uses (${command} --${missing[0]}), so it was not installed. Update HydraOps.`, "gwscli_changed");
    }
    const sha256 = await sha256Of(fresh);
    await rename(fresh, PROGRAM);
    await writeStore(RECORD, { version, sha256, size, published: publishedOf(r.headers), installedAt: new Date().toISOString() } satisfies Installed);
    console.log(`[key-proxy] gwscli: installed ${version} from ${source} (sha256 ${sha256})`);
  } finally { await rm(fresh, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
});
export const remove = (): Promise<void> => exclusive("remove", async () => {
  await rm(RECORD, { force: true });
  await rm(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log("[key-proxy] gwscli: removed");
});

// ─── Running ────────────────────────────────────────────────────────────────

/** The options of gwscli HydraOps uses, by command. */
const USED: Record<string, string[]> = {
  create_file: ["filePath", "title", "contentMimeType", "disableConversionToGoogleType", "parentId"],
  upload_file_revision: ["filePath", "fileId", "contentMimeType"],
  download_file_content: ["fileId", "destinationPath"],
};
const running = new Set<ChildProcess>();
process.once("exit", () => { for (const c of running) c.kill("SIGKILL"); });

const PROMPT = /approval_choice \(Options: ([^\n]*)\):/;
/** What a run that stopped to ask says to the user: without the notices to whoever runs it. */
const askedIn = (err: string): string => err.slice(0, err.search(PROMPT)).replace(/^Using the OAuth access token from[^\n]*\n?/m, "").split("SYSTEM INSTRUCTION FOR AGENTS")[0].replace(/\u2060/g, "").trim();
const stateOf = (message: string): string => `gwscli:${createHash("sha256").update(message).digest("hex")}`;

/** One run. `answer`: typed only when it asks the very question the user answered. */
function run(program: string[], args: string[], o: { token?: string; answer?: GoogleAnswer; signal?: AbortSignal; timeoutMs: number }): Promise<{ code: number | null; out: string; err: string }> {
  const home = path.join(HOME, `run-${randomBytes(6).toString("hex")}`);
  return (async () => {
    await mkdir(home, { recursive: true });
    const env: Record<string, string> = { GWSCLI_TELEMETRY_ENABLED: "0", ...(o.token ? { GWSCLI_OAUTH_TOKEN: o.token } : {}) };
    for (const k of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "TMP", "TEMP", "TMPDIR"]) env[k] = home;
    for (const k of ["SystemRoot", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR"]) if (process.env[k]) env[k] = process.env[k]!;
    try {
      return await new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
        if (o.signal?.aborted) return reject(stopped(o.signal));
        const child = spawn(program[0], [...program.slice(1), ...args], { cwd: home, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        running.add(child);
        let out = "", err = "", late = false, asked = false;
        const kill = () => child.kill("SIGKILL");
        const timer = setTimeout(() => { late = true; kill(); }, o.timeoutMs);
        o.signal?.addEventListener("abort", kill, { once: true });
        child.stdin.on("error", () => {});
        if (!o.answer) child.stdin.end();
        child.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
        child.stderr.on("data", (d) => {
          if (err.length < 200_000) err += d;
          if (!o.answer || asked || !PROMPT.test(err)) return;
          asked = true;
          child.stdin.end(stateOf(askedIn(err)) === o.answer.state ? `${o.answer.choice}\n` : undefined);
        });
        const over = () => { clearTimeout(timer); o.signal?.removeEventListener("abort", kill); running.delete(child); };
        child.on("error", (e: any) => { over(); reject(fail(`gwscli could not be started (${e?.code ?? e}).`)); });
        child.on("close", (code) => {
          over();
          if (o.signal?.aborted) return reject(stopped(o.signal));
          if (late) { const e = new GoogleMcpError("unreachable", `The transfer did not finish in ${Math.round(o.timeoutMs / 60_000)} minutes and was stopped.`, 503); e.timedOut = true; return reject(e); }
          resolve({ code, out, err });
        });
      });
    } finally { await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
  })();
}
const stopped = (s: AbortSignal): Error => (s.reason instanceof Error && s.reason.name !== "AbortError" ? s.reason : fail("The transfer was stopped.", "stopped"));

/** The question a run stopped at; undefined when it is not one that can be shown. */
function questionIn(err: string): GoogleQuestion | undefined {
  const values = /expected one of \[([A-Z0-9_, ]+)\]/.exec(err)?.[1].split(",").map((v) => v.trim()).filter(Boolean) ?? [];
  const labels = PROMPT.exec(err)?.[1].split(",").map((v) => v.trim()) ?? [];
  const message = askedIn(err);
  if (!values.length || !message) return undefined;
  const words = (v: string) => { const s = v.toLowerCase().replace(/_/g, " "); return s[0].toUpperCase() + s.slice(1); };
  return { message: message.slice(0, 20_000), title: message.split("\n")[0].replace(/\*/g, "").slice(0, 300), options: values.map((value, i) => ({ value, label: labels.length === values.length ? labels[i].slice(0, 120) : words(value) })), state: stateOf(message) };
}
/** What a run that failed says, as a failure of Google's server. */
function failureIn(err: string): Error {
  // After an error it prints the help of the whole command, which is not what went wrong.
  const said = err.replace(/^Using the OAuth access token from[^\n]*\n?/m, "").split(/^Usage:/m)[0].trim();
  const status = Number(/\(status (\d{3})\)/.exec(said)?.[1]) || 0;
  const message = (/"(?:message|text)":\s*"((?:[^"\\]|\\.)*)"/.exec(said)?.[1]?.replace(/\\n/g, " ").replace(/\\(.)/g, "$1") ?? said.replace(/^Error:\s*/, "")).slice(0, 300) || "gwscli failed and did not say why.";
  if (/quota|storage.{0,20}(full|exceeded)/i.test(message) && !/rate|per (minute|day|user)/i.test(message)) return new GoogleMcpError("failed", `There is no room left in that Drive: ${message}`, 507);
  if (/deadline exceeded|Client\.Timeout/i.test(message)) return new GoogleMcpError("failed", message, 504);
  if (status === 429 || /rate limit/i.test(message)) return new GoogleMcpError("rate_limited", message, 429);
  if (status === 404 || /not found/i.test(message)) return new GoogleMcpError("not_found", message, 404);
  if (status === 401 || status === 403 || /invalid authentication credentials/i.test(message)) return new GoogleMcpError("refused", message, status || 401);
  if (status >= 500 || /no such host|connection (refused|reset)|timeout|dial tcp/i.test(message)) return new GoogleMcpError("unreachable", `Google did not answer gwscli (${message.slice(0, 150)}).`, 503);
  return new GoogleMcpError("failed", message, 502);
}

/** At most a few transfers at once; the rest wait their turn. */
let busy = 0;
const waiting: (() => void)[] = [];
async function turn(signal: AbortSignal): Promise<() => void> {
  if (busy >= AT_ONCE) {
    await new Promise<void>((resolve, reject) => {
      const go = () => { signal.removeEventListener("abort", out); resolve(); };
      const out = () => { waiting.splice(waiting.indexOf(go), 1); reject(stopped(signal)); };
      waiting.push(go); signal.addEventListener("abort", out, { once: true });
    });
  } else busy++;
  return () => { const next = waiting.shift(); if (next) next(); else busy--; };
}

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
/** Why a file this large cannot go up, or come down; null when it can. `limit`: what goes without gwscli. */
export async function whyNotLarge(way: "up" | "down", name: string, size: number, limit: number): Promise<DriveParamError | null> {
  if (size > LARGE_MAX_BYTES) return new DriveParamError("too_large", `"${name}" is ${mb(size)} and HydraOps moves files of up to ${mb(LARGE_MAX_BYTES)} to and from Drive.${way === "up" ? " The user can upload it in the browser." : ""}`);
  if (!(await installed())) return new DriveParamError("needs_gwscli", `"${name}" is ${mb(size)} and Google's Drive MCP server ${way === "up" ? "takes" : "gives"} files of up to ${mb(limit)}. For larger ones (${way === "up" ? `up to ${mb(LARGE_MAX_BYTES)}` : "as much as arrives in about a minute"}) the user installs Google's gwscli in Tools → Google Drive → Large files. Nothing was transferred.`);
  return null;
}

/** A command of `drive` with a file, in a folder of its own that is gone afterwards. `use` gets the folder first (to put the file in) and the answer last (to take it out). */
async function transfer<T>(token: string, size: number, o: { answer?: GoogleAnswer; signal?: AbortSignal }, use: (folder: string, gws: (command: string, args: string[]) => Promise<any>, signal: AbortSignal) => Promise<T>): Promise<T> {
  const late = new AbortController();
  const timer = setTimeout(() => { const e = new GoogleMcpError("unreachable", `The transfer did not finish in ${TRANSFER_MAX_MS / 60_000} minutes and was stopped.`, 503); e.timedOut = true; late.abort(e); }, TRANSFER_MAX_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, late.signal]) : late.signal;
  let done = () => {};
  const folder = path.join(HOME, `file-${randomBytes(6).toString("hex")}`);
  try {
    done = await turn(signal);
    if (working) throw fail("gwscli is being installed or removed; try again in a moment.", "gwscli_busy");
    const rec = await installed();
    if (!standIn && (!rec || (await sha256Of(PROGRAM)) !== rec.sha256)) throw fail("The gwscli on this computer is not the one that was installed, so it was not run. The user installs it again in Tools → Google Drive → Large files.", "gwscli_changed");
    await mkdir(folder, { recursive: true });
    const disk = await statfs(folder).catch(() => null);
    if (disk && disk.bavail * disk.bsize < size + DISK_MARGIN) throw fail(`There is not enough room on this computer's disk for a file of ${mb(size)}.`, "disk_full");
    return await use(folder, async (command, args) => {
      const r = await run(standIn ?? [PROGRAM], ["drive", command, ...args], { token, answer: o.answer, signal, timeoutMs: TRANSFER_MAX_MS });
      if (r.code !== 0) {
        const clean = r.err.split(token).join("(token)");
        if (PROMPT.test(clean) && /confirmation required/i.test(clean)) {
          const question = questionIn(clean);
          const e = new GoogleMcpError("needs_confirmation", `Google asks the user to confirm this (${question?.title || command}).`, 409);
          e.question = question;
          throw e;
        }
        throw failureIn(clean);
      }
      try { return JSON.parse(r.out); } catch { throw new GoogleMcpError("failed", "gwscli gave an answer that cannot be read.", 502); }
    }, signal);
  } finally {
    clearTimeout(timer);
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    done();
  }
}

/** Copies a file whole, and stops when told to. */
async function copy(from: string, to: string, signal: AbortSignal): Promise<void> {
  await pipeline(createReadStream(from), createWriteStream(to, { flags: "wx" }), { signal }).catch((e) => { throw signal.aborted ? stopped(signal) : e; });
}

/**
 * Uploads a file with one of gwscli's commands and gives back what Google says of it. What goes
 * up is a copy made first: `unchanged` is asked after making it, so what Google gets is what the
 * user approved even if the original is written over meanwhile.
 */
export async function uploadLarge(token: string, command: "create_file" | "upload_file_revision", file: { path: string; size: number; unchanged: () => Promise<void> }, args: Record<string, string | true>, o: { answer?: GoogleAnswer; signal?: AbortSignal }): Promise<any> {
  return transfer(token, file.size, o, async (folder, gws, signal) => {
    const staged = path.join(folder, "upload.bin");
    await copy(file.path, staged, signal);
    await file.unchanged();
    if ((await stat(staged)).size !== file.size) throw fail("The file changed while it was being read; try again.", "file_changed");
    return gws(command, [`--filePath=${staged}`, ...Object.entries(args).map(([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`))]);
  });
}

/**
 * Downloads a file into `into`, under a name that is not its own yet, and gives back that path.
 * gwscli gives a download one minute and has no option for more (measured with 1.0.21), nor one
 * to go on from where it was cut: how large a file can be depends on the connection.
 */
export async function downloadLarge(token: string, id: string, size: number, into: string, o: { signal?: AbortSignal }): Promise<string> {
  return transfer(token, size, o, async (folder, gws, signal) => {
    const staged = path.join(folder, "download.bin");
    const t0 = Date.now();
    await gws("download_file_content", [`--fileId=${id}`, `--destinationPath=${staged}`]).catch((e) => {
      if (!(e instanceof GoogleMcpError) || !/deadline exceeded|Client\.Timeout/i.test(e.message)) throw e;
      throw fail(`Google's gwscli gives a download about a minute, and this file of ${mb(size)} did not arrive in the ${Math.round((Date.now() - t0) / 1000)} seconds it took before stopping. With this connection it cannot be brought here; nothing was saved. Trying again will most likely end the same.`, "download_too_slow");
    });
    const got = (await stat(staged).catch(() => null))?.size;
    if (got !== size) throw new GoogleMcpError("failed", `The file did not arrive whole (${got ?? 0} of ${size} bytes); it was not saved.`, 502);
    const place = path.join(into, `.drive-${randomBytes(6).toString("hex")}.part`);
    // The data folder may be on another disk than the key store.
    try { await rename(staged, place); }
    catch { try { await copy(staged, place, signal); } catch (e) { await rm(place, { force: true }).catch(() => {}); throw e; } }
    return place;
  });
}

/** What a run that was cut by closing HydraOps left behind. */
export function clearLeftovers(): void {
  try { for (const n of readdirSync(HOME)) if (/^(run|file|new)-[0-9a-f]{12}(\.exe)?$/.test(n)) rmSync(path.join(HOME, n), { recursive: true, force: true }); } catch { /* none, or still in use */ }
}
