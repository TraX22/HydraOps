import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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

export async function loadDirectoryAddons(
  dirPath: string,
  source: "native" | "my_addons",
  registry: ToolRegistry,
): Promise<LoadedAddons> {
  const problems: AddonProblem[] = [];
  const addons: LoadedAddon[] = [];
  let entries: string[];
  try {
    entries = (await readdir(dirPath)).sort();
  } catch {
    console.warn(`[Addons] Directory ${dirPath} not found or unreadable, skipping...`);
    return { addons, problems };
  }

  for (const entry of entries) {
    const entryPath = join(dirPath, entry);
    // A hidden folder (.git, .DS_Store's kin) and node_modules are nobody's add-on.
    if (entry.startsWith(".") || entry === "node_modules") continue;
    let isDir = false;
    try { isDir = (await stat(entryPath)).isDirectory(); } catch { /* gone meanwhile */ }
    if (!isDir) continue;

    // An add-on with an addon.json is held to it: a file that cannot be used loads nothing,
    // rather than loading the code as if the file were not there.
    const read = await manifestOf(entryPath, entry);
    if ("error" in read) {
      problems.push({ folder: entry, kind: "bad_manifest", detail: read.error });
      console.warn(`[Addons] ${source}/${entry}: ${ADDON_MANIFEST_FILE} cannot be used (${read.error}), nothing loaded`);
      continue;
    }
    const manifest = read.manifest;

    let moduleToImport: string | null = null;
    for (const name of ["index.ts", "index.js"]) {
      try { if ((await stat(join(entryPath, name))).isFile()) { moduleToImport = join(entryPath, name); break; } } catch { /* not that one */ }
    }
    if (!moduleToImport) {
      problems.push({ folder: entry, kind: "no_entry" });
      console.warn(`[Addons] ${source}/${entry}: no index.ts nor index.js, nothing loaded`);
      continue;
    }

    let module: Record<string, unknown>;
    try {
      module = await import(pathToFileURL(moduleToImport).href);
    } catch (e) {
      problems.push({ folder: entry, kind: "load_error", detail: loadErrorDetail(e) });
      console.error(`[Addons] Failed to load tool from ${moduleToImport}:`, e);
      continue;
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
    if (loaded > 0) addons.push({ folder: entry, manifest, tools: loadedNames });
  }
  return { addons, problems };
}
