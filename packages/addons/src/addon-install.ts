/**
 * Installing an add-on from the catalog: which files one may bring, what its code may
 * import, and what an update changes for the user. No I/O here: the API downloads and
 * writes, and asks this module what to make of what it has in hand.
 *
 * An add-on is code that runs unrestricted once loaded, and nothing here pretends otherwise.
 * These checks are what lets the user see what they install: every file is shown, an import
 * of a package that is not there is refused before it fails at start, and an update says
 * which tools are new or do something else than before.
 */
import { ADDON_PAGE_DIR, ADDON_PAGE_ONLY_EXTENSIONS } from './addon-page.js';
import { builtinModules } from 'node:module';
import path from 'node:path';
import type { McpToolClass } from './provenance';
import { ADDON_MANIFEST_FILE, type AddonManifest } from './addon-manifest';
import { originFrom, type GitHubOrigin } from './skills-github';

/** Written by HydraOps in an installed add-on's folder: where it came from and what was written. */
export const ADDON_INSTALL_FILE = '.install.json';
export const ADDON_LIMITS = { maxFiles: 40, maxFileBytes: 256 * 1024, maxTotalBytes: 1024 * 1024 } as const;
const ADDON_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.json', '.md']);
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

export interface AddonFile { path: string; content: string }
export interface AddonInstallRecord {
  /** catalog: the HydraOps catalog, which is reviewed. github: a repository, which nobody at HydraOps looked at. agent: written by an agent of this installation and approved by the user (see addon-proposal.ts). */
  source: 'catalog' | 'github' | 'agent';
  /** For one an agent wrote: which agent. */
  agentId?: string;
  /** For one from GitHub: the repository, the ref it follows, the commit installed and its folder. */
  origin?: GitHubOrigin;
  version: string;
  installedAt: string;
  /** sha256 of each file as written, to tell later whether the user edited one. */
  files: Record<string, string>;
}

/** A file an add-on may bring: source, JSON or Markdown, inside its folder, three levels deep at most. */
export function isAllowedAddonPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 200 || p.includes('\\')) return false;
  const parts = p.split('/');
  if (parts.length > 4 || parts.some((s) => !SEGMENT_RE.test(s) || s.includes('..') || s === 'node_modules')) return false;
  const ext = path.posix.extname(p).toLowerCase();
  // A page's own files (HTML, CSS, SVG) belong in ui/, its folder, and nowhere else.
  if (ADDON_PAGE_ONLY_EXTENSIONS.has(ext)) return parts[0] === ADDON_PAGE_DIR && parts.length > 1;
  return ADDON_EXTENSIONS.has(ext);
}

/** Why a set of files cannot be an add-on, or null. */
export function addonFilesProblem(files: { path: string; size: number }[]): string | null {
  if (files.length > ADDON_LIMITS.maxFiles) return `it has more than ${ADDON_LIMITS.maxFiles} files`;
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    if (!isAllowedAddonPath(f.path)) return `the file "${String(f.path).slice(0, 80)}" is not one an add-on may bring`;
    const key = f.path.toLowerCase();
    if (seen.has(key)) return `the file "${f.path}" is listed twice`;
    seen.add(key);
    if (f.size > ADDON_LIMITS.maxFileBytes) return `the file "${f.path}" is too large`;
    total += f.size;
  }
  if (total > ADDON_LIMITS.maxTotalBytes) return 'it is too large';
  // Whether it needs code (it names tools) is for whoever has read its addon.json: see addonContentsProblem.
  if (!seen.has(ADDON_MANIFEST_FILE)) return `it has no ${ADDON_MANIFEST_FILE}`;
  return null;
}

export interface AddonImportFinding {
  file: string;
  /**
   * package: a package that is not available; outside: a path that leaves the folder;
   * dynamic: an import whose target is computed; syntax: TypeScript that has to be turned
   * into other code (an enum, a constructor that declares fields), which the installed app
   * cannot do.
   */
  kind: 'package' | 'outside' | 'dynamic' | 'syntax';
  detail: string;
}

const BUILTINS = new Set(builtinModules.filter((m) => !m.startsWith('_')));
const isCode = (p: string) => /\.(ts|js|mjs)$/i.test(p);

/** Comments and the bodies of template strings out, so an example in a comment is not taken for an import. */
function withoutComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'") {
      const q = c; out += c; i++;
      while (i < src.length && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') { out += src[i++]; } out += src[i++] ?? ''; }
      out += src[i++] ?? '';
      continue;
    }
    out += c; i++;
  }
  return out;
}

/**
 * What the code imports that an add-on cannot count on. Only `zod`, what Node.js brings and
 * the add-on's own files are there when it loads; anything else would fail at start, so it is
 * refused before installing. An import whose target is computed cannot be read from the text:
 * it is reported, for the user to see, and does not stop the install.
 */
export function scanAddonImports(files: AddonFile[]): AddonImportFinding[] {
  const findings: AddonImportFinding[] = [];
  const add = (f: AddonImportFinding) => { if (findings.length < 60 && !findings.some((x) => x.file === f.file && x.kind === f.kind && x.detail === f.detail)) findings.push(f); };
  for (const file of files) {
    if (!isCode(file.path)) continue;
    const src = withoutComments(file.content);
    const literal = /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(["'])([^"'\n]{1,300})\1/g;
    for (let m = literal.exec(src); m; m = literal.exec(src)) {
      const spec = m[2];
      if (spec.startsWith('.')) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), spec));
        if (target.startsWith('..') || path.posix.isAbsolute(target)) add({ file: file.path, kind: 'outside', detail: spec });
        continue;
      }
      if (spec.startsWith('/') || /^[A-Za-z]:/.test(spec) || spec.startsWith('file:')) { add({ file: file.path, kind: 'outside', detail: spec }); continue; }
      if (spec.startsWith('node:') || BUILTINS.has(spec) || BUILTINS.has(spec.split('/')[0])) continue;
      if (spec === 'zod' || spec.startsWith('zod/')) continue;
      add({ file: file.path, kind: 'package', detail: spec });
    }
    const computed = /\b(import|require)\s*\(\s*(?!["'])([^)\n]{0,60})/g;
    for (let m = computed.exec(src); m; m = computed.exec(src)) add({ file: file.path, kind: 'dynamic', detail: `${m[1]}(${m[2].trim()}…)` });
    // The installed app runs an add-on's TypeScript by taking the types out and nothing else.
    // Code that only exists once TypeScript has rewritten it loads from source and fails
    // there, so an add-on that has it is not one that works everywhere. (`declare enum` is
    // only a type and is fine.)
    if (/\.ts$/i.test(file.path)) {
      const enums = /(?:^|[\n;{}])[ \t]*(?:export[ \t]+)?(?:const[ \t]+)?enum[ \t]+([A-Za-z_$][\w$]*)/g;
      for (let m = enums.exec(src); m; m = enums.exec(src)) add({ file: file.path, kind: 'syntax', detail: `enum ${m[1]}` });
      const fields = /\bconstructor\s*\(\s*(?:public|private|protected|readonly)\s+[A-Za-z_$]/g;
      for (let m = fields.exec(src); m; m = fields.exec(src)) add({ file: file.path, kind: 'syntax', detail: 'constructor(private …)' });
    }
  }
  return findings;
}

/** The findings that stop an install: the add-on would not load (here, or in the installed app), or reaches outside its folder. */
export const blockingImports = (findings: AddonImportFinding[]) => findings.filter((f) => f.kind !== 'dynamic');

export interface AddonToolChange { name: string; class?: McpToolClass; was?: McpToolClass; change: 'new' | 'changed' | 'same' | 'removed' }
/** A service the add-on's code calls with a key, before and after: `changed` is another address, other headers or other keys. */
export interface AddonServiceChange { name: string; url?: string; was?: string; change: 'new' | 'changed' | 'same' | 'removed' }
export interface AddonChanges {
  from: string;
  to: string;
  tools: AddonToolChange[];
  /** Empty when neither version has a service. */
  services: AddonServiceChange[];
  /** The connection it brings, before and after; absent when neither version has one. `changed`: it is started another way, is somewhere else, takes other keys or its tools are classed differently. */
  connection?: { title: string; change: 'new' | 'changed' | 'same' | 'removed' };
  /** The skills it brings; empty when neither version has any. A skill whose text changed is `same`: the files say what changed. */
  skills: { name: string; change: 'new' | 'same' | 'removed' }[];
  files: { path: string; change: 'new' | 'changed' | 'removed' }[];
  /**
   * The update brings a tool that was not there, or one that does something else than before,
   * or it calls a service it did not call, or the same one at another address or with other
   * headers, or it brings a connection it did not bring (or the same one changed), or a skill
   * that was not there. The user switched the add-on on for what it did then: such an update
   * leaves it off.
   */
  widens: boolean;
}

/** What an update changes for the user: tool by tool, then file by file. */
export function addonChanges(
  before: { manifest: AddonManifest | null; version: string; files: Record<string, string> },
  after: { manifest: AddonManifest; files: Record<string, string> },
): AddonChanges {
  const old = before.manifest?.tools ?? {};
  const tools: AddonToolChange[] = [];
  for (const [name, cls] of Object.entries(after.manifest.tools)) {
    if (!(name in old)) tools.push({ name, class: cls, change: 'new' });
    else if (old[name] !== cls) tools.push({ name, class: cls, was: old[name], change: 'changed' });
    else tools.push({ name, class: cls, change: 'same' });
  }
  for (const [name, cls] of Object.entries(old)) if (!(name in after.manifest.tools)) tools.push({ name, was: cls, change: 'removed' });
  const oldServices = before.manifest?.services ?? {};
  const newServices = after.manifest.services ?? {};
  const services: AddonServiceChange[] = [];
  for (const [name, s] of Object.entries(newServices)) {
    const was = oldServices[name];
    if (!was) services.push({ name, url: s.url, change: 'new' });
    else if (JSON.stringify(was) !== JSON.stringify(s)) services.push({ name, url: s.url, was: was.url, change: 'changed' });
    else services.push({ name, url: s.url, change: 'same' });
  }
  for (const [name, s] of Object.entries(oldServices)) if (!(name in newServices)) services.push({ name, was: s.url, change: 'removed' });
  const oldConn = before.manifest?.connection;
  const newConn = after.manifest.connection;
  const connection: AddonChanges['connection'] = newConn
    ? { title: newConn.title, change: !oldConn ? 'new' : JSON.stringify(oldConn) !== JSON.stringify(newConn) ? 'changed' : 'same' }
    : oldConn ? { title: oldConn.title, change: 'removed' } : undefined;
  const oldSkills = before.manifest?.skills ?? [];
  const newSkills = after.manifest.skills ?? [];
  const skills: AddonChanges['skills'] = [
    ...newSkills.map((name) => ({ name, change: oldSkills.includes(name) ? 'same' as const : 'new' as const })),
    ...oldSkills.filter((name) => !newSkills.includes(name)).map((name) => ({ name, change: 'removed' as const })),
  ];
  const files: AddonChanges['files'] = [];
  for (const [p, sha] of Object.entries(after.files)) {
    if (!(p in before.files)) files.push({ path: p, change: 'new' });
    else if (before.files[p] !== sha) files.push({ path: p, change: 'changed' });
  }
  for (const p of Object.keys(before.files)) if (!(p in after.files)) files.push({ path: p, change: 'removed' });
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    from: before.version, to: after.manifest.version, tools, services, ...(connection ? { connection } : {}), skills, files,
    // Without the old addon.json there is nothing to compare what the tools did with.
    widens: !before.manifest || tools.some((t) => t.change === 'new' || t.change === 'changed') || services.some((s) => s.change === 'new' || s.change === 'changed')
      || connection?.change === 'new' || connection?.change === 'changed' || skills.some((s) => s.change === 'new'),
  };
}

/** Reads the record HydraOps left in an installed add-on's folder; null for anything else. */
export function parseInstallRecord(raw: string): AddonInstallRecord | null {
  try {
    const j = JSON.parse(raw);
    if ((j?.source !== 'catalog' && j?.source !== 'github' && j?.source !== 'agent') || typeof j.version !== 'string' || !j.files || typeof j.files !== 'object') return null;
    const origin = j.source === 'github' ? originFrom(j.origin) : null;
    // One from GitHub without a readable origin could never be told from another repository's: not a record.
    if (j.source === 'github' && !origin) return null;
    const files: Record<string, string> = {};
    for (const [p, sha] of Object.entries(j.files)) if (isAllowedAddonPath(p) && typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha)) files[p] = sha;
    return { source: j.source, ...(origin ? { origin } : {}), ...(j.source === 'agent' && typeof j.agentId === 'string' ? { agentId: j.agentId.slice(0, 80) } : {}), version: j.version.slice(0, 30), installedAt: typeof j.installedAt === 'string' ? j.installedAt.slice(0, 40) : '', files };
  } catch { return null; }
}

/** Is version `a` newer than `b`? Both as 1.2.3; anything else compares as not newer. */
export function isNewerVersion(a: string, b: string): boolean {
  const parse = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim())?.slice(1).map(Number);
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
