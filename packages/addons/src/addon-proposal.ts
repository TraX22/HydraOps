/**
 * addon-proposal.ts — an add-on an agent proposes with `create_addon`.
 *
 * The agent gives what the add-on is (name, title, description, its tools with their
 * classes, and optionally services, a connection and skills) and its files. HydraOps writes
 * the `addon.json` itself from those fields, so what the user approves on the card and what
 * is installed are held to the same rules as an add-on from the catalog: the files an add-on
 * may bring, the imports its code may have, TypeScript the installed app can run, tools named
 * with their class.
 *
 * No I/O here. The tool uses it to refuse a proposal that could never be installed before the
 * user is asked anything; the API uses it for the approval card and again when installing.
 */
import { createHash } from 'node:crypto';
import { ADDON_MANIFEST_FILE, ADDON_SCHEMA, readAddonManifest, type AddonManifest } from './addon-manifest.js';
import { ADDON_INSTALL_FILE, addonFilesProblem, blockingImports, isAllowedAddonPath, scanAddonImports, type AddonImportFinding } from './addon-install.js';
import { addonContentsProblem } from './addon-bundle.js';

export const PROPOSAL_LIMITS = { maxFiles: 20, maxFileChars: 60_000 };

export interface ProposedAddon {
  manifest: AddonManifest;
  /** Every file as it would be written, `addon.json` included, with its sha256. */
  files: { path: string; content: string; sha256: string }[];
  /** What a reading of the code finds that does not stop an install (an import whose target is computed). */
  findings: AddonImportFinding[];
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Reads the arguments of a `create_addon` call: the add-on they describe, or why it cannot be
 * one. `agentId` goes in as the author.
 */
export function proposedAddon(args: any, agentId = ''): ProposedAddon | { error: string } {
  const a = args && typeof args === 'object' ? args : {};
  const name = text(a.name, 80);
  if (!name) return { error: 'name is missing: the add-on\'s folder, lower case with "-" or "_" (for example home-lights).' };
  const given = Array.isArray(a.files) ? a.files : [];
  if (given.length > PROPOSAL_LIMITS.maxFiles) return { error: `too many files (${PROPOSAL_LIMITS.maxFiles} at most).` };
  const files: { path: string; content: string }[] = [];
  for (const f of given) {
    const p = text(f?.path, 200).replace(/\\/g, '/').replace(/^\.\//, '');
    const content = typeof f?.content === 'string' ? f.content : '';
    if (!isAllowedAddonPath(p)) return { error: `"${p || '?'}" is not a file an add-on may bring: .ts, .js, .mjs, .json or .md, inside its folder, three folders deep at most.` };
    // HydraOps writes these two itself: what the add-on is comes from the fields of the call.
    if (p === ADDON_MANIFEST_FILE || p === ADDON_INSTALL_FILE) return { error: `do not send ${p}: HydraOps writes it from the name, title, description and tools you give.` };
    if (!content.trim()) return { error: `the file ${p} is empty.` };
    if (content.length > PROPOSAL_LIMITS.maxFileChars) return { error: `the file ${p} is too long (${PROPOSAL_LIMITS.maxFileChars} characters at most): split it.` };
    if (files.some((x) => x.path.toLowerCase() === p.toLowerCase())) return { error: `the file ${p} is sent twice.` };
    files.push({ path: p, content });
  }
  const raw = {
    schema: ADDON_SCHEMA,
    name,
    title: text(a.title, 60) || name,
    version: text(a.version, 30) || '1.0.0',
    author: agentId ? `${agentId} (agent)` : 'an agent',
    license: '',
    description: text(a.description, 500),
    ...(a.tools !== undefined ? { tools: a.tools } : {}),
    ...(a.services !== undefined ? { services: a.services } : {}),
    ...(a.connection !== undefined ? { connection: a.connection } : {}),
    ...(a.skills !== undefined ? { skills: a.skills } : {}),
  };
  const manifestText = JSON.stringify(raw, null, 2) + '\n';
  const read = readAddonManifest(manifestText, name);
  if ('error' in read) return { error: `the add-on is not valid: ${read.error}.` };
  if (read.manifest.description.length < 20) return { error: 'the description is too short: say what the add-on gives the agent, in one or two sentences.' };
  const all = [{ path: ADDON_MANIFEST_FILE, content: manifestText }, ...files];
  const sized = all.map((f) => ({ path: f.path, size: Buffer.byteLength(f.content, 'utf-8') }));
  const filesProblem = addonFilesProblem(sized);
  if (filesProblem) return { error: `the add-on is not valid: ${filesProblem}.` };
  const incomplete = addonContentsProblem(read.manifest, all.map((f) => f.path));
  if (incomplete) return { error: `the add-on is not complete: ${incomplete}.` };
  const found = scanAddonImports(all);
  const blocking = blockingImports(found);
  if (blocking.length) {
    const syntax = blocking.filter((f) => f.kind === 'syntax');
    const rest = blocking.filter((f) => f.kind !== 'syntax');
    return {
      error: 'the code cannot be installed: ' + [
        rest.length ? `it imports ${rest.map((f) => `${f.detail} (${f.file})`).join(', ')}; an add-on has only zod, what Node.js brings and its own files` : '',
        syntax.length ? `it uses ${syntax.map((f) => `${f.detail} (${f.file})`).join(', ')}; write TypeScript that only needs its types removed (a const object or a union instead of an enum, fields declared in the class)` : '',
      ].filter(Boolean).join('; ') + '.',
    };
  }
  return {
    manifest: read.manifest,
    files: all.map((f) => ({ ...f, sha256: createHash('sha256').update(f.content, 'utf-8').digest('hex') })),
    findings: found.filter((f) => !blocking.includes(f)),
  };
}
