/**
 * Add-ons from any public GitHub repository. An add-on is a folder with an addon.json and an
 * index.ts (or index.js): the repository's root, or folders anywhere inside it. Everything is
 * read at ONE commit, the commit the preview shows, and that commit is what gets installed:
 * a branch that moves on afterwards changes nothing of what the user read.
 *
 * Nobody at HydraOps looked at this code. The catalog is reviewed; a repository is whatever
 * its owner pushed. The preview says so, and the installed add-on keeps saying so on its card.
 *
 * The reading of GitHub (addresses, the API's limits, the short memory of its answers) is the
 * one skills use, in skills-github.ts.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ADDON_MANIFEST_FILE, readAddonManifest, type AddonManifest } from './addon-manifest.js';
import { addonContentsProblem } from './addon-bundle.js';
import { ADDON_LIMITS, isAllowedAddonPath } from './addon-install.js';
import {
  GitHubError, headCommit, parseGitHubSkillUrl, rawText, repoInfo, tree,
  type FetchLike, type GitHubOrigin, type GitHubRef, type TreeEntry,
} from './skills-github.js';

/** How many add-ons of one repository are read for the listing; the rest are named, not described. */
export const GITHUB_ADDONS_LISTED = 30;
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build']);

export interface GitHubAddonSummary {
  /** Folder inside the repository, '' for its root. */
  path: string;
  /** Null when the addon.json could not be read or is not valid; `problem` says why. */
  manifest: AddonManifest | null;
  problem?: string;
  fileCount: number;
  bytes: number;
}

export interface GitHubAddonRepo {
  owner: string;
  repo: string;
  ref: string;
  commit: string;
  description: string;
  stars: number;
  license: string | null;
  path: string;
  addons: GitHubAddonSummary[];
  /** GitHub cut the file listing short (a very large repository): some add-ons may be missing. */
  truncated: boolean;
}

export interface GitHubAddonDetail {
  manifest: AddonManifest;
  files: { path: string; content: string; sha256: string }[];
  /** Files of the folder that are not installed: another kind of file, or too large. */
  skipped: { path: string; reason: 'not-allowed' | 'too-large' }[];
  origin: GitHubOrigin;
  /** The repository's license, as GitHub reads it; null when it declares none. */
  license: string | null;
}

const hiddenOrSkipped = (folder: string) => folder.split('/').some((seg) => seg.startsWith('.') || SKIPPED_DIRS.has(seg));

/** The add-on folders a tree holds under `base`: every folder with an addon.json, hidden ones left out. */
export function addonFoldersIn(files: TreeEntry[], base: string): string[] {
  const prefix = base ? `${base}/` : '';
  const folders: string[] = [];
  for (const f of files) {
    if (path.posix.basename(f.path) !== ADDON_MANIFEST_FILE) continue;
    const folder = path.posix.dirname(f.path) === '.' ? '' : path.posix.dirname(f.path);
    if (base && folder !== base && !folder.startsWith(prefix)) continue;
    if (hiddenOrSkipped(folder)) continue;
    folders.push(folder);
  }
  return folders.sort();
}

/**
 * The files of one add-on folder, as paths relative to it. Hidden files and folders are left
 * out, and so is whatever belongs to another add-on nested inside (a folder with its own
 * addon.json): an add-on at the repository's root does not swallow the ones beside it.
 */
export function addonFilesOf(all: TreeEntry[], folder: string, others: string[]): { path: string; size: number }[] {
  const prefix = folder ? `${folder}/` : '';
  const nested = others.filter((o) => o !== folder && (folder === '' || o.startsWith(prefix))).map((o) => `${o}/`);
  const out: { path: string; size: number }[] = [];
  for (const f of all) {
    if (prefix && !f.path.startsWith(prefix)) continue;
    if (nested.some((n) => f.path.startsWith(n))) continue;
    const rel = f.path.slice(prefix.length);
    if (!rel || rel.split('/').some((seg) => seg.startsWith('.') || SKIPPED_DIRS.has(seg))) continue;
    out.push({ path: rel, size: f.size });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** An addon.json read where it stands in a repository: its own `name` is the folder it will have in my_addons. */
function manifestFrom(text: string | null): { manifest: AddonManifest } | { error: string } {
  if (text === null) return { error: 'its addon.json could not be read from GitHub' };
  let name = '';
  try { name = String(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)?.name ?? ''); } catch { /* readAddonManifest says it */ }
  return readAddonManifest(text, name);
}

const parse = (input: string): GitHubRef => {
  const ref = parseGitHubSkillUrl(input, ADDON_MANIFEST_FILE);
  if (!ref) throw new GitHubError('bad_url', 'That is not a GitHub repository, folder or addon.json address.');
  return ref;
};

/** What a GitHub address holds: the repository's facts, the commit its ref points at now, and every add-on folder under it. */
export async function previewGitHubAddons(input: string, opts: { fetch?: FetchLike } = {}): Promise<GitHubAddonRepo> {
  const ref = parse(input);
  const fetchImpl = opts.fetch ?? fetch;
  const info = await repoInfo(fetchImpl, ref);
  const refName = ref.ref ?? info.defaultBranch;
  const commit = await headCommit(fetchImpl, ref, refName);
  const t = await tree(fetchImpl, ref, commit);
  const all = addonFoldersIn(t.files, '');
  const folders = addonFoldersIn(t.files, ref.path);
  if (!folders.length) throw new GitHubError('no_addons', ref.path ? `No addon.json under "${ref.path}" in that repository.` : 'That repository has no add-ons (no addon.json anywhere outside hidden folders).');
  const addons = await Promise.all(folders.map(async (folder, i): Promise<GitHubAddonSummary> => {
    const files = addonFilesOf(t.files, folder, all);
    const base = { path: folder, fileCount: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
    if (i >= GITHUB_ADDONS_LISTED) return { ...base, manifest: null, problem: 'not read: open it by its own address' };
    const read = manifestFrom(await rawText(fetchImpl, ref, commit, folder ? `${folder}/${ADDON_MANIFEST_FILE}` : ADDON_MANIFEST_FILE, 64 * 1024));
    return 'error' in read ? { ...base, manifest: null, problem: read.error } : { ...base, manifest: read.manifest };
  }));
  return { owner: ref.owner, repo: ref.repo, ref: refName, commit, description: info.description, stars: info.stars, license: info.license, path: ref.path, addons, truncated: t.truncated };
}

/**
 * One add-on folder in full, at one commit: its addon.json and the content of every file
 * that would be installed. `commit` pins what is read; without it, the ref's current commit.
 */
export async function readGitHubAddon(input: string, opts: { fetch?: FetchLike; commit?: string } = {}): Promise<GitHubAddonDetail> {
  const ref = parse(input);
  const fetchImpl = opts.fetch ?? fetch;
  const info = await repoInfo(fetchImpl, ref);
  const refName = ref.ref ?? info.defaultBranch;
  const commit = opts.commit && /^[0-9a-f]{40}$/.test(opts.commit) ? opts.commit : await headCommit(fetchImpl, ref, refName);
  const t = await tree(fetchImpl, ref, commit);
  const entries = addonFilesOf(t.files, ref.path, addonFoldersIn(t.files, ''));
  if (!entries.some((f) => f.path === ADDON_MANIFEST_FILE)) throw new GitHubError('not_an_addon', `No addon.json in "${ref.path || '/'}" of that repository.`);
  const at = (p: string) => (ref.path ? `${ref.path}/${p}` : p);
  const read = manifestFrom(await rawText(fetchImpl, ref, commit, at(ADDON_MANIFEST_FILE), 64 * 1024));
  if ('error' in read) throw new GitHubError('not_an_addon', `Its addon.json cannot be used: ${read.error}.`);
  const lacking = addonContentsProblem(read.manifest, entries.map((f) => f.path));
  if (lacking) throw new GitHubError('not_an_addon', `The add-on in "${ref.path || '/'}" is not complete: ${lacking}.`);
  const files: GitHubAddonDetail['files'] = [];
  const skipped: GitHubAddonDetail['skipped'] = [];
  let total = 0;
  for (const f of entries) {
    if (!isAllowedAddonPath(f.path)) { skipped.push({ path: f.path, reason: 'not-allowed' }); continue; }
    if (f.size > ADDON_LIMITS.maxFileBytes) { skipped.push({ path: f.path, reason: 'too-large' }); continue; }
    if (files.length >= ADDON_LIMITS.maxFiles) throw new GitHubError('too_large', `The add-on has more than ${ADDON_LIMITS.maxFiles} files.`);
    const content = await rawText(fetchImpl, ref, commit, at(f.path), ADDON_LIMITS.maxFileBytes);
    if (content === null) throw new GitHubError('github_error', `The file ${f.path} could not be read from GitHub.`);
    total += Buffer.byteLength(content, 'utf-8');
    if (total > ADDON_LIMITS.maxTotalBytes) throw new GitHubError('too_large', `The add-on is larger than ${Math.round(ADDON_LIMITS.maxTotalBytes / 1024)} KB.`);
    files.push({ path: f.path, content, sha256: createHash('sha256').update(Buffer.from(content, 'utf-8')).digest('hex') });
  }
  return { manifest: read.manifest, files, skipped: skipped.slice(0, 60), origin: { repo: `${ref.owner}/${ref.repo}`, ref: refName, commit, path: ref.path }, license: info.license };
}
