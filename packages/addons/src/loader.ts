import { createHash, randomBytes } from "node:crypto";
import { cp, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ToolRegistry } from "./registry.js";
import { HydraTool } from "./types.js";
import { ADDON_MANIFEST_FILE, manifestToolRisk, readAddonManifest, type AddonManifest, type LoadedAddon } from "./addon-manifest.js";

/**
 * Why a folder of my_addons gave no tool, or fewer than it meant to. Kept by the registry
 * so the Add-ons view can show it on a card: an add-on that fails to load is otherwise
 * simply absent from the list, and the only trace is a line in a log.
 */
export interface AddonProblem {
  /** The add-on's folder name inside my_addons. */
  folder: string;
  /**
   * no_entry: no index.ts nor index.js in the folder.
   * load_error: the module threw while loading (a syntax error, a missing import).
   * no_tools: it loaded and exports nothing that is a tool.
   * incomplete_tool: an export has a name but lacks part of what a tool needs.
   * name_taken: a tool of that name already exists; the add-on's was not loaded.
   * bad_manifest: its addon.json cannot be used; nothing of the add-on was loaded.
   * undeclared_tool: the code exports a tool its addon.json does not name; it was not loaded.
   * missing_tool: its addon.json names a tool the code does not export.
   */
  kind: "no_entry" | "load_error" | "no_tools" | "incomplete_tool" | "name_taken" | "bad_manifest" | "undeclared_tool" | "missing_tool";
  /** The tool the problem is about, when it is about one. */
  tool?: string;
  /** load_error: what the runtime said. incomplete_tool: the missing fields. bad_manifest: what is wrong with the file. */
  detail?: string;
}

const TOOL_FIELDS = ["name", "description", "schema", "execute"] as const;
const DETAIL_MAX = 600;

/** What the runtime said, short enough for a card: the first lines, without the stack. */
export function loadErrorDetail(e: unknown): string {
  const message = String((e as any)?.message ?? e ?? "").replace(/\r/g, "");
  const lines = message.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*at\s/.test(l));
  const text = lines.slice(0, 6).join("\n");
  return text.length > DETAIL_MAX ? text.slice(0, DETAIL_MAX - 1) + "…" : text;
}

/** The fields of a tool an exported object lacks; null when it is not meant as a tool at all. */
export function missingToolFields(exported: unknown): string[] | null {
  if (!exported || typeof exported !== "object" || Array.isArray(exported)) return null;
  const o = exported as Record<string, unknown>;
  // Meant as a tool: it names itself and has at least one other part of one.
  if (typeof o.name !== "string" || !o.name) return null;
  if (!("execute" in o) && !("schema" in o) && !("description" in o)) return null;
  return TOOL_FIELDS.filter((f) => (f === "execute" ? typeof o[f] !== "function" : !o[f]));
}

/** What loading a folder of add-ons gave: the add-ons that loaded something, and what did not load. */
export interface LoadedAddons { addons: LoadedAddon[]; problems: AddonProblem[] }

/** The add-on's addon.json: the manifest, null when it has none, or why it cannot be used. */
async function manifestOf(entryPath: string, folder: string): Promise<{ manifest: AddonManifest | null } | { error: string }> {
  let source: string;
  try {
    source = await readFile(join(entryPath, ADDON_MANIFEST_FILE), "utf-8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return { manifest: null };
    return { error: `it could not be read (${String(e?.code ?? e?.message ?? e).slice(0, 60)})` };
  }
  return readAddonManifest(source, folder);
}

// ── An add-on's own files, imported without their extension ─────────────────────────────
//
// `import { x } from "./lib/x"` is how most TypeScript is written, and it works in an
// installation from source, where the TypeScript loader resolves it. The installed app runs
// its services as plain Node, which asks for the full name ("./lib/x.ts") and otherwise says
// the module cannot be found: the same add-on worked on one computer and not on another.
// So, for imports made from inside the add-ons directory and only for those, a relative
// path Node does not find is tried again with the endings a file of an add-on can have.
// Nothing changes for an import that already resolves, nor for the application's own code.
const addonRoots = new Set<string>();
let importHookOn = false;
const sameRoot = (url: string, root: string) => (process.platform === "win32" ? url.toLowerCase().startsWith(root.toLowerCase()) : url.startsWith(root));

/** The file a relative import of an add-on means, when Node did not find it as written; null when there is none. */
export function addonImportTarget(specifier: string, parentURL: string): string | null {
  let base: string;
  try { base = fileURLToPath(new URL(specifier, parentURL)); } catch { return null; }
  const candidates = [`${base}.ts`, `${base}.js`, `${base}.mjs`, join(base, "index.ts"), join(base, "index.js")];
  // TypeScript's own convention: the import says "./x.js" and the file is x.ts.
  if (/\.m?js$/.test(base)) candidates.unshift(base.replace(/\.m?js$/, ".ts"));
  for (const c of candidates) {
    try { if (existsSync(c) && statSync(c).isFile()) return c; } catch { /* not that one */ }
  }
  return null;
}

function resolveAddonImports(dirPath: string): void {
  addonRoots.add(pathToFileURL(dirPath).href.replace(/\/?$/, "/"));
  const registerHooks = (nodeModule as any).registerHooks as undefined | ((hooks: { resolve: (specifier: string, context: any, nextResolve: (s: string, c?: any) => any) => any }) => unknown);
  // A Node without this (older than 22.15) keeps its own rule: the full name.
  if (importHookOn || typeof registerHooks !== "function") return;
  importHookOn = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (err: any) {
        const parent = String(context?.parentURL ?? "");
        const relative = specifier.startsWith("./") || specifier.startsWith("../");
        const notFound = err?.code === "ERR_MODULE_NOT_FOUND" || err?.code === "ERR_UNSUPPORTED_DIR_IMPORT";
        if (!relative || !notFound || ![...addonRoots].some((root) => sameRoot(parent, root))) throw err;
        const target = addonImportTarget(specifier, parent);
        // Only inside the add-ons directory: an import that climbs out of it is left to fail as it did.
        if (!target || ![...addonRoots].some((root) => sameRoot(pathToFileURL(target).href, root))) throw err;
        return nextResolve(pathToFileURL(target).href, context);
      }
    },
  });
}

/** Is this entry of my_addons an add-on's folder? A hidden folder (.git, the copies below) and node_modules are nobody's add-on. */
async function isAddonFolder(dirPath: string, entry: string): Promise<boolean> {
  if (entry.startsWith(".") || entry === "node_modules") return false;
  try { return (await stat(join(dirPath, entry))).isDirectory(); } catch { return false; }
}

/**
 * Loads one add-on: its addon.json is read from its folder, its code is imported from
 * `importDir` (the folder itself, or a copy of it: see reloadDirectoryAddons).
 */
async function loadOneAddon(
  dirPath: string, entry: string, source: "native" | "my_addons", registry: ToolRegistry, importDir: string,
): Promise<{ addon: LoadedAddon | null; problems: AddonProblem[] }> {
  const problems: AddonProblem[] = [];
  const entryPath = join(dirPath, entry);
  // An add-on with an addon.json is held to it: a file that cannot be used loads nothing,
  // rather than loading the code as if the file were not there.
  const read = await manifestOf(entryPath, entry);
  if ("error" in read) {
    problems.push({ folder: entry, kind: "bad_manifest", detail: read.error });
    console.warn(`[Addons] ${source}/${entry}: ${ADDON_MANIFEST_FILE} cannot be used (${read.error}), nothing loaded`);
    return { addon: null, problems };
  }
  const manifest = read.manifest;
  // An add-on that only brings a connection or skills has no code to load: it is there, with no tools.
  if (manifest && Object.keys(manifest.tools).length === 0) {
    console.log(`[Addons] ${source}/${entry}: no tools of its own (it brings a connection or skills)`);
    return { addon: { folder: entry, manifest, tools: [] }, problems };
  }

  let moduleToImport: string | null = null;
  for (const name of ["index.ts", "index.js"]) {
    try { if ((await stat(join(importDir, name))).isFile()) { moduleToImport = join(importDir, name); break; } } catch { /* not that one */ }
  }
  if (!moduleToImport) {
    problems.push({ folder: entry, kind: "no_entry" });
    console.warn(`[Addons] ${source}/${entry}: no index.ts nor index.js, nothing loaded`);
    return { addon: null, problems };
  }

  let module: Record<string, unknown>;
  try {
    module = await import(pathToFileURL(moduleToImport).href);
  } catch (e) {
    // What the runtime says names the file it read. When that was a copy, the user is told the file they have.
    const said = loadErrorDetail(e);
    const detail = importDir === entryPath ? said : said.split(importDir).join(entryPath).split(importDir.split("\\").join("/")).join(entryPath.split("\\").join("/"));
    problems.push({ folder: entry, kind: "load_error", detail });
    console.error(`[Addons] Failed to load tool from ${join(entryPath, moduleToImport.slice(importDir.length + 1))}:`, e);
    return { addon: null, problems };
  }

  let loaded = 0;
  let flagged = 0;
  const loadedNames: string[] = [];
  const seenNames = new Set<string>();
  for (const key of Object.keys(module)) {
    const exported = module[key];
    const missing = missingToolFields(exported);
    if (missing === null) continue;
    const name = String((exported as any).name);
    seenNames.add(name);
    if (missing.length > 0) {
      problems.push({ folder: entry, kind: "incomplete_tool", tool: name.slice(0, 80), detail: missing.join(", ") });
      console.warn(`[Addons] ${source}/${entry}: '${name}' lacks ${missing.join(", ")}, not loaded`);
      flagged++;
      continue;
    }
    // A tool of that name is already there (a native one, or another add-on's): it stays.
    // An add-on must never quietly take the place of the tool an agent was granted.
    if (registry.getNativeToolNames().includes(name)) {
      problems.push({ folder: entry, kind: "name_taken", tool: name.slice(0, 80) });
      console.warn(`[Addons] ${source}/${entry}: a tool named '${name}' already exists, the add-on's was not loaded`);
      flagged++;
      continue;
    }
    // What the add-on's file says is what the user was shown: a tool it does not name stays out.
    const declared = manifest ? manifestToolRisk(manifest, name) : null;
    if (manifest && !declared) {
      problems.push({ folder: entry, kind: "undeclared_tool", tool: name.slice(0, 80) });
      console.warn(`[Addons] ${source}/${entry}: '${name}' is not named in ${ADDON_MANIFEST_FILE}, not loaded`);
      flagged++;
      continue;
    }
    const tool = exported as HydraTool;
    tool.source = source;
    tool.addon = entry;
    // And a tool it names runs under the class the file gives it, whatever the code says of itself.
    if (declared) tool.risk = declared;
    registry.registerNative(tool);
    loaded++;
    loadedNames.push(tool.name);
    console.log(`[Addons] Loaded tool '${tool.name}' from ${source}/${entry}`);
  }
  for (const declaredName of Object.keys(manifest?.tools ?? {})) {
    if (seenNames.has(declaredName)) continue;
    problems.push({ folder: entry, kind: "missing_tool", tool: declaredName });
    console.warn(`[Addons] ${source}/${entry}: ${ADDON_MANIFEST_FILE} names '${declaredName}', which the code does not export`);
    flagged++;
  }
  if (loaded === 0 && flagged === 0) {
    problems.push({ folder: entry, kind: "no_tools" });
    console.warn(`[Addons] ${source}/${entry}: the module exports no tool`);
  }
  // In the order the file gives them (the author's), when there is one.
  const order = Object.keys(manifest?.tools ?? {});
  if (order.length) loadedNames.sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return { addon: loaded > 0 ? { folder: entry, manifest, tools: loadedNames } : null, problems };
}

// ── Reading my_addons again without restarting ──────────────────────────────────────────
//
// Node keeps every module it has imported, by its address: importing an add-on's index.ts a
// second time gives back the first, whatever the file says now, and so do the files it
// imports in turn. So a version of an add-on that this process has not loaded yet is
// imported from a COPY of its folder, in my_addons/.loaded/<folder>-<digest>: a new address,
// hence a fresh module and fresh files under it. The copy sits inside my_addons so that
// `zod` resolves from it exactly as from the add-on's own folder.
//
// What cannot be done is to unload: the versions before stay in this process's memory
// until it restarts. For add-ons of a few kilobytes that is nothing; it is why a reload is
// asked for (an install, a button) and not run on every change of a file.

/** The folder, inside the add-ons directory, that holds the copies versions are imported from. */
export const ADDON_COPIES_DIR = ".loaded";
const DIGEST_FILE_MAX = 4 * 1024 * 1024;

/** One value for everything in an add-on's folder (hidden entries and node_modules aside): it changes when any file does. */
export async function addonFolderDigest(folderPath: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 6) return;
    let names: string[];
    try { names = (await readdir(join(folderPath, rel))).sort(); } catch { return; }
    for (const name of names) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const p = rel ? `${rel}/${name}` : name;
      let info;
      try { info = await stat(join(folderPath, p)); } catch { continue; }
      if (info.isDirectory()) { hash.update(`d:${p}\n`); await walk(p, depth + 1); continue; }
      if (!info.isFile()) continue;
      // A very large file is told apart by its size and date, not read whole.
      if (info.size > DIGEST_FILE_MAX) { hash.update(`f:${p}:${info.size}:${Math.floor(info.mtimeMs)}\n`); continue; }
      hash.update(`f:${p}:`);
      try { hash.update(await readFile(join(folderPath, p))); } catch { hash.update("unreadable"); }
      hash.update("\n");
    }
  };
  await walk("", 1);
  return hash.digest("hex");
}

// Where each version of each add-on was imported from, in this process: `<dir>|<folder>|<digest>` → folder.
const importedFrom = new Map<string, string>();

/** A copy of the add-on's folder for this version, made once whichever process gets there first. */
async function copyForVersion(dirPath: string, entry: string, digest: string): Promise<string> {
  const copies = join(dirPath, ADDON_COPIES_DIR);
  const target = join(copies, `${entry}-${digest.slice(0, 16)}`);
  if (await stat(target).then((s) => s.isDirectory()).catch(() => false)) return target;
  await mkdir(copies, { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
  try {
    await cp(join(dirPath, entry), tmp, {
      recursive: true,
      filter: (src) => { const name = src.split(/[\\/]/).pop() ?? ""; return src === join(dirPath, entry) || (!name.startsWith(".") && name !== "node_modules"); },
    });
    // Another process may have put the same version there meanwhile: theirs is as good.
    await rename(tmp, target).catch(async (e) => { if (!(await stat(target).then((s) => s.isDirectory()).catch(() => false))) throw e; });
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
  return target;
}

/** Loads every add-on of the directory, each from its own folder. Used once, when the process starts. */
export async function loadDirectoryAddons(
  dirPath: string,
  source: "native" | "my_addons",
  registry: ToolRegistry,
): Promise<LoadedAddons> {
  const problems: AddonProblem[] = [];
  const addons: LoadedAddon[] = [];
  resolveAddonImports(dirPath);
  let entries: string[];
  try {
    entries = (await readdir(dirPath)).sort();
  } catch {
    console.warn(`[Addons] Directory ${dirPath} not found or unreadable, skipping...`);
    return { addons, problems };
  }
  for (const entry of entries) {
    if (!(await isAddonFolder(dirPath, entry))) continue;
    const entryPath = join(dirPath, entry);
    const digest = await addonFolderDigest(entryPath);
    importedFrom.set(`${dirPath}|${entry}|${digest}`, entryPath);
    registry.addonDigests.set(entry, digest);
    const one = await loadOneAddon(dirPath, entry, source, registry, entryPath);
    problems.push(...one.problems);
    if (one.addon) addons.push(one.addon);
  }
  return { addons, problems };
}

export interface AddonReload {
  /** Folders that are new or whose files changed: read again. */
  reloaded: string[];
  /** Folders that are gone: their tools were taken out. */
  removed: string[];
  /** Folders left as they were. */
  unchanged: number;
}

/**
 * Brings the registry in line with what the directory holds now. A folder whose files are
 * the ones already loaded is left alone (its tools are the same objects as before); a new
 * or changed one has its tools taken out and is loaded again; one that is gone has its
 * tools taken out. The registry's list of add-ons and of problems is updated in place.
 */
export async function reloadDirectoryAddons(dirPath: string, registry: ToolRegistry): Promise<AddonReload> {
  const result: AddonReload = { reloaded: [], removed: [], unchanged: 0 };
  resolveAddonImports(dirPath);
  let entries: string[] = [];
  try { entries = (await readdir(dirPath)).sort(); } catch { /* no directory: every add-on is gone */ }
  const present: string[] = [];
  for (const entry of entries) if (await isAddonFolder(dirPath, entry)) present.push(entry);

  for (const folder of [...registry.addonDigests.keys()]) {
    if (present.includes(folder)) continue;
    registry.forgetAddon(folder);
    registry.addonDigests.delete(folder);
    result.removed.push(folder);
    console.log(`[Addons] my_addons/${folder} is gone: its tools were taken out`);
  }
  for (const entry of present) {
    const entryPath = join(dirPath, entry);
    const digest = await addonFolderDigest(entryPath);
    if (registry.addonDigests.get(entry) === digest) { result.unchanged++; continue; }
    registry.forgetAddon(entry);
    const key = `${dirPath}|${entry}|${digest}`;
    let importDir = importedFrom.get(key);
    let one: { addon: LoadedAddon | null; problems: AddonProblem[] };
    try {
      if (!importDir) { importDir = await copyForVersion(dirPath, entry, digest); importedFrom.set(key, importDir); }
      one = await loadOneAddon(dirPath, entry, "my_addons", registry, importDir);
    } catch (e) {
      one = { addon: null, problems: [{ folder: entry, kind: "load_error", detail: `it could not be prepared for loading (${loadErrorDetail(e)})` }] };
      console.error(`[Addons] my_addons/${entry}: could not be read again:`, e);
    }
    registry.addonDigests.set(entry, digest);
    registry.addonProblems.push(...one.problems);
    if (one.addon) registry.loadedAddons.push(one.addon);
    result.reloaded.push(entry);
  }
  registry.loadedAddons.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  return result;
}

/** Removes the copies left by earlier runs. Called by one process (the API) when it starts: what is in memory does not need them. */
export async function clearAddonCopies(dirPath: string, olderThanMs = 60 * 60_000): Promise<number> {
  const copies = join(dirPath, ADDON_COPIES_DIR);
  let removed = 0;
  for (const name of await readdir(copies).catch(() => [] as string[])) {
    const p = join(copies, name);
    const info = await stat(p).catch(() => null);
    if (!info || Date.now() - info.mtimeMs < olderThanMs) continue;
    await rm(p, { recursive: true, force: true }).then(() => { removed++; }).catch(() => {});
  }
  return removed;
}
