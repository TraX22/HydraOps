import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolRegistry } from "./registry.js";
import { HydraTool } from "./types.js";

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
   */
  kind: "no_entry" | "load_error" | "no_tools" | "incomplete_tool" | "name_taken";
  /** The tool the problem is about, when it is about one. */
  tool?: string;
  /** load_error: what the runtime said. incomplete_tool: the missing fields. */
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

export async function loadDirectoryAddons(
  dirPath: string,
  source: "native" | "my_addons",
  registry: ToolRegistry,
): Promise<AddonProblem[]> {
  const problems: AddonProblem[] = [];
  let entries: string[];
  try {
    entries = (await readdir(dirPath)).sort();
  } catch {
    console.warn(`[Addons] Directory ${dirPath} not found or unreadable, skipping...`);
    return problems;
  }

  for (const entry of entries) {
    const entryPath = join(dirPath, entry);
    // A hidden folder (.git, .DS_Store's kin) and node_modules are nobody's add-on.
    if (entry.startsWith(".") || entry === "node_modules") continue;
    let isDir = false;
    try { isDir = (await stat(entryPath)).isDirectory(); } catch { /* gone meanwhile */ }
    if (!isDir) continue;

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
    for (const key of Object.keys(module)) {
      const exported = module[key];
      const missing = missingToolFields(exported);
      if (missing === null) continue;
      const name = String((exported as any).name);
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
      const tool = exported as HydraTool;
      tool.source = source;
      registry.registerNative(tool);
      loaded++;
      console.log(`[Addons] Loaded tool '${tool.name}' from ${source}/${entry}`);
    }
    if (loaded === 0 && flagged === 0) {
      problems.push({ folder: entry, kind: "no_tools" });
      console.warn(`[Addons] ${source}/${entry}: the module exports no tool`);
    }
  }
  return problems;
}
