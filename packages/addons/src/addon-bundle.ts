/**
 * addon-bundle.ts — what an add-on brings besides its own tools: a connection and skills.
 *
 * An add-on's `addon.json` can declare a connection (an MCP server, in the same words a
 * catalog connection uses: how it is started or where it is, the keys it takes, what each of
 * its tools does) and skills (folders under `skills/` in the add-on, each with its SKILL.md).
 * HydraOps puts them where connections and skills always are: the connection as an entry of
 * the MCP configuration, the skills in the skills folder. Both carry the name of the add-on
 * they came from, so each view can say so, and so they leave with it: when the add-on is
 * removed, or switched off, its connection and its skills are too.
 *
 * No I/O here: the API reads and writes, and asks this module what an add-on's connection
 * entry is, whose an entry is, and which of an add-on's files are a skill's.
 */
import { createHash } from 'node:crypto';
import { parsePreset, presetEntryHash, presetServerEntry, type ConnectionPreset } from './presets.js';
import { SKILL_FILE, isValidSkillName } from './skills.js';

/** The connection an add-on brings: a catalog connection's fields, without the ones the add-on itself gives (name, version, author). */
export type AddonConnection = Pick<ConnectionPreset, 'title' | 'server' | 'secrets' | 'requires' | 'toolRisk' | 'toolsMd' | 'tips'>;

/** The folder of an add-on its skills live in. */
export const ADDON_SKILLS_DIR = 'skills';
export const ADDON_BUNDLE_LIMITS = { maxSkills: 10 };

/** The marker an entry of the MCP configuration carries when an add-on put it there. */
export interface AddonConnectionMarker { name: string; version: string; hash: string }

/**
 * Reads the `connection` of an `addon.json`, by the rules of a catalog connection (the
 * launchers allowed, https for an address, a key named and never written, and so on).
 */
export function parseAddonConnection(raw: unknown, addon: { title: string; version: string; description: string }): { connection: AddonConnection } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '"connection" must be an object' };
  const c = raw as Record<string, unknown>;
  const parsed = parsePreset({
    // The add-on is what has a name and a version; these two only satisfy the shared rules.
    name: 'addon', version: addon.version, description: addon.description,
    title: c.title ?? addon.title, server: c.server, secrets: c.secrets, requires: c.requires, toolRisk: c.toolRisk, tips: c.tips,
  });
  if ('error' in parsed) return { error: `"connection": ${parsed.error}` };
  const p = parsed.preset;
  return { connection: { title: p.title, server: p.server, ...(p.secrets ? { secrets: p.secrets } : {}), requires: p.requires, toolRisk: p.toolRisk, toolsMd: p.toolsMd, tips: p.tips } };
}

/** Reads the `skills` of an `addon.json`: the names of the folders under `skills/`. */
export function parseAddonSkills(raw: unknown): { skills: string[] } | { error: string } {
  if (raw === undefined) return { skills: [] };
  if (!Array.isArray(raw)) return { error: '"skills" must be a list of names' };
  if (raw.length > ADDON_BUNDLE_LIMITS.maxSkills) return { error: `"skills" names more than ${ADDON_BUNDLE_LIMITS.maxSkills} skills` };
  const skills: string[] = [];
  for (const name of raw) {
    if (!isValidSkillName(name)) return { error: `skill name "${String(name).slice(0, 40)}" is not valid (lower case, digits and "-")` };
    if (skills.includes(name)) return { error: `skill "${name}" is named twice` };
    skills.push(name);
  }
  return { skills };
}

/**
 * The entry an add-on's connection has in the MCP configuration. As for a catalog
 * connection, what is the user's in the entry it replaces is kept: the values of the
 * variables it still defines. `off` forces the switch off (the add-on is off); otherwise the
 * switch is the one the entry had, on for a new one.
 */
export function addonConnectionEntry(folder: string, version: string, connection: AddonConnection, previous: any, off: boolean): Record<string, unknown> {
  const asPreset: ConnectionPreset = { name: 'addon', description: '', version, author: '', ...connection };
  const { preset: _marker, ...entry } = presetServerEntry(asPreset, previous) as Record<string, unknown> & { preset?: unknown };
  if (off) entry.switch = 'off';
  const marker: AddonConnectionMarker = { name: folder, version, hash: presetEntryHash(entry) };
  return { ...entry, addon: marker };
}

/** The add-on an entry of the MCP configuration came from, or null for any other entry. */
export function addonMarkerOf(entry: any): AddonConnectionMarker | null {
  const m = entry?.addon;
  return m && typeof m === 'object' && typeof m.name === 'string' && typeof m.version === 'string' && typeof m.hash === 'string' ? { name: m.name, version: m.version, hash: m.hash } : null;
}

/** The files of one skill among an add-on's files (`skills/<name>/…`), with their paths as the skill has them. */
export function addonSkillFiles<T extends { path: string }>(files: T[], skill: string): (T & { skillPath: string })[] {
  const prefix = `${ADDON_SKILLS_DIR}/${skill}/`;
  return files.filter((f) => f.path.startsWith(prefix)).map((f) => ({ ...f, skillPath: f.path.slice(prefix.length) }));
}

/**
 * Why a set of files cannot be the add-on its `addon.json` describes, or null: tools need
 * the code that exports them, and each skill named needs its SKILL.md.
 */
export function addonContentsProblem(manifest: { tools: Record<string, unknown>; skills?: string[] }, paths: string[]): string | null {
  const has = (p: string) => paths.includes(p);
  if (Object.keys(manifest.tools).length && !has('index.ts') && !has('index.js')) return 'its addon.json names tools and it has no index.ts nor index.js';
  for (const s of manifest.skills ?? []) if (!has(`${ADDON_SKILLS_DIR}/${s}/${SKILL_FILE}`)) return `its addon.json names the skill "${s}" and it has no ${ADDON_SKILLS_DIR}/${s}/${SKILL_FILE}`;
  return null;
}

/** One value for a skill's files, to tell whether the copy in the skills folder is the add-on's current one. */
export function skillFilesDigest(files: { skillPath: string; content: string }[]): string {
  const h = createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.skillPath < b.skillPath ? -1 : 1))) h.update(`${f.skillPath}\n${f.content.length}\n${f.content}\n`);
  return h.digest('hex');
}
