/**
 * addon-manifest.ts — `addon.json`, the file that says what an add-on is and what it brings.
 *
 * An add-on is a folder in my_addons. Without this file it is what it always was: a module
 * whose exported tools are loaded, and nothing is known of it until its code has run. With
 * it, HydraOps can say what the add-on is BEFORE running a line of it: its name, version,
 * author and license, and each tool it brings with what that tool does (reads outside
 * content, acts, both). That is what a preview shows before installing, what an update is
 * compared against, and what the loader holds the code to: a tool the file does not declare
 * is not loaded, and a declared tool runs under the class the file gives it, whatever the
 * code says of itself.
 *
 * It also names the services the add-on's code calls with a key (`services`): where each one
 * is and which headers carry the key. The key itself is typed by the user on the add-on's
 * card and put in the request by the key-proxy (see @hydraops/config addon-services.ts), so
 * the add-on's code never holds it.
 *
 * And it names what the add-on brings besides its own tools: a connection (an MCP server) and
 * skills (see addon-bundle.ts). An add-on can be only that, with no code of its own.
 */
import { parseAddonServices, type AddonService } from '@hydraops/config';
import { isMcpToolClass, riskOfClass, type McpToolClass, type ToolRisk } from './provenance.js';
import { parseAddonConnection, parseAddonSkills, type AddonConnection } from './addon-bundle.js';
import { parseAddonSettings, type AddonSetting } from './addon-settings.js';
import { parseAddonActions, type AddonAction } from './addon-actions.js';
import { parseAddonPage, type AddonPage } from './addon-page.js';

export const ADDON_MANIFEST_FILE = 'addon.json';
/** The only `schema` this version reads. A newer one is refused, with the reason, not guessed at. */
export const ADDON_SCHEMA = 1;

export interface AddonManifest {
  schema: number;
  /** The add-on's id: the name of its folder. */
  name: string;
  /** What the interface calls it. */
  title: string;
  version: string;
  description: string;
  author: string;
  license: string;
  homepage?: string;
  /** The tools its code brings, each with what it does. Empty for an add-on that only brings a connection or skills. */
  tools: Record<string, McpToolClass>;
  /** The connection (an MCP server) it brings. */
  connection?: AddonConnection;
  /** The skills it brings: the names of the folders under `skills/`. Absent when it has none. */
  skills?: string[];
  /** What it asks its user for on its card (see addon-settings.ts). Absent when it asks nothing. */
  settings?: Record<string, AddonSetting>;
  /** Buttons on its card, each running one of its tools (see addon-actions.ts). Absent when it has none. */
  actions?: Record<string, AddonAction>;
  /** A page of its own, `ui/index.html` (see addon-page.ts). Absent when it has none. */
  page?: AddonPage;
  /** The services its code calls through `hydra.fetch`, by name. Absent when it has none. */
  services?: Record<string, AddonService>;
}

// A folder's name as well as an id: lower case, digits, single "-" or "_" between them.
const NAME_RE = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const TITLE_RE = /^[^\u0000-\u001f\u007f<>]{1,60}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.-]{1,40})?$/;
const TOOL_RE = /^[a-z][a-z0-9_]{1,63}$/;
const MAX_TOOLS = 40;

export const isValidAddonName = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && NAME_RE.test(v);

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * Validates an `addon.json` already parsed as JSON, for the add-on in `folder`. Strict on
 * what decides behaviour (the name, the tools and their classes), lenient on the prose.
 */
export function parseAddonManifest(raw: unknown, folder: string): { manifest: AddonManifest } | { error: string } {
  const m = raw as any;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { error: 'it is not a JSON object' };
  if (m.schema !== ADDON_SCHEMA) {
    return { error: typeof m.schema === 'number' && m.schema > ADDON_SCHEMA ? `it is written for a newer HydraOps (schema ${m.schema}); update HydraOps to use it` : '"schema" must be 1' };
  }
  if (!isValidAddonName(m.name)) return { error: '"name" must be lower-case letters and digits, with single "-" or "_" between them' };
  if (m.name !== folder) return { error: `"name" is "${m.name}" and its folder is "${folder}": they must be the same` };
  if (typeof m.title !== 'string' || !TITLE_RE.test(m.title.trim())) return { error: '"title" is missing or not valid (60 characters at most)' };
  if (typeof m.version !== 'string' || !VERSION_RE.test(m.version)) return { error: '"version" must look like 1.0.0' };
  const description = text(m.description, 500);
  if (!description) return { error: '"description" is missing' };
  const title = m.title.trim();
  let connection: AddonConnection | undefined;
  if (m.connection !== undefined) {
    const c = parseAddonConnection(m.connection, { title, version: m.version, description });
    if ('error' in c) return { error: c.error };
    connection = c.connection;
  }
  const s = parseAddonSkills(m.skills);
  if ('error' in s) return { error: s.error };
  const asks = parseAddonSettings(m.settings);
  if ('error' in asks) return { error: asks.error };
  const brings = !!connection || s.skills.length > 0;
  // An add-on that brings a connection or skills may have no tools of its own.
  if (m.tools === undefined && brings) m.tools = {};
  if (!m.tools || typeof m.tools !== 'object' || Array.isArray(m.tools)) return { error: '"tools" must be a map of each tool to what it does' };
  const entries = Object.entries(m.tools);
  if (!entries.length && !brings) return { error: '"tools" names no tool' };
  if (entries.length > MAX_TOOLS) return { error: `"tools" names more than ${MAX_TOOLS} tools` };
  const tools: Record<string, McpToolClass> = {};
  for (const [tool, cls] of entries) {
    if (!TOOL_RE.test(tool)) return { error: `tool name "${String(tool).slice(0, 40)}" is not valid (lower case, digits and "_", starting with a letter)` };
    if (!isMcpToolClass(cls)) return { error: `tools.${tool} must be one of: neutral, read, acts, both, approve` };
    tools[tool] = cls;
  }
  const homepage = text(m.homepage, 200);
  if (homepage && !homepage.startsWith('https://')) return { error: '"homepage" must be an https address' };
  const parsed = parseAddonServices(m.services);
  if ('error' in parsed) return { error: parsed.error };
  const buttons = parseAddonActions(m.actions, tools);
  if ('error' in buttons) return { error: buttons.error };
  const ownPage = parseAddonPage(m.page);
  if ('error' in ownPage) return { error: ownPage.error };
  return {
    manifest: {
      schema: ADDON_SCHEMA,
      name: m.name,
      title,
      version: m.version,
      description,
      author: text(m.author, 80),
      license: text(m.license, 40),
      ...(homepage ? { homepage } : {}),
      tools,
      ...(Object.keys(parsed.services).length ? { services: parsed.services } : {}),
      ...(connection ? { connection } : {}),
      ...(s.skills.length ? { skills: s.skills } : {}),
      ...(Object.keys(asks.settings).length ? { settings: asks.settings } : {}),
      ...(Object.keys(buttons.actions).length ? { actions: buttons.actions } : {}),
      ...(ownPage.page ? { page: ownPage.page } : {}),
    },
  };
}

/** Reads the text of an `addon.json`: the manifest, or why it cannot be used. */
export function readAddonManifest(source: string, folder: string): { manifest: AddonManifest } | { error: string } {
  if (source.length > 64 * 1024) return { error: 'it is larger than 64 KB' };
  let raw: unknown;
  try { raw = JSON.parse(source.replace(/^﻿/, '')); } catch (e: any) { return { error: `it is not valid JSON (${String(e?.message ?? e).slice(0, 120)})` }; }
  return parseAddonManifest(raw, folder);
}

/** What a declared tool may do, as the rest of HydraOps reads it. */
export function manifestToolRisk(manifest: AddonManifest, tool: string): ToolRisk | null {
  const cls = manifest.tools[tool];
  return cls ? riskOfClass(cls) : null;
}

/** One add-on as the registry knows it: its folder, what its file says, and the tools that loaded. */
export interface LoadedAddon {
  folder: string;
  /** Null for an add-on without an `addon.json` (copied in by hand, as before). */
  manifest: AddonManifest | null;
  /** The names of its tools that were loaded. */
  tools: string[];
}
