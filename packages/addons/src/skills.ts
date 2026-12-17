/**
 * Skills: step-by-step know-how an agent reads when a task calls for it.
 *
 * A skill is a folder with a SKILL.md (the open Agent Skills format: YAML frontmatter
 * with name + description, then Markdown instructions) and optional reference files.
 * They live in `skillsDir` and are global; an agent uses them only when its tools.md
 * grants `skills`, and writes new ones only with `create_skill` (always held for the
 * user's approval, see provenance.ts).
 *
 * Progressive disclosure: the system prompt carries only each skill's name and
 * description (skillsPromptSection); the agent opens the full text with skills_view
 * when a request matches, and a reference file only when the skill points to it.
 * That keeps the prompt small for local models.
 *
 * Installed skills are trusted instructions (the user installed or approved them), so
 * what skills_view returns is NOT wrapped as external content. The trust decision is
 * made before a skill lands here: the Skills panel shows it and scanSkill's findings
 * before installing, and a skill an agent writes waits for the user's approval.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { builtinSkillsDir, skillsDir } from '@hydraops/config';
import { redactSecrets } from './guard.js';

export const SKILL_FILE = 'SKILL.md';
/** Where HydraOps records how a skill got here (catalog / agent). Hidden from listings. */
export const SKILL_SIDECAR = '.hydraops.json';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const isValidSkillName = (name: unknown): name is string => typeof name === 'string' && NAME_RE.test(name);

export const SKILL_LIMITS = {
  maxFiles: 50,
  maxFileBytes: 128 * 1024,
  maxTotalBytes: 1024 * 1024,
  /** Skills listed in the system prompt; past this the list is cut (and says so). */
  maxInPrompt: 120,
  /** Characters of a skill's description in that list (see skillLineForPrompt). */
  maxDescriptionInPrompt: 100,
  /** What skills_view hands back at most. */
  maxViewChars: 40_000,
};

/** Text files only. Script files may travel with a skill, but HydraOps never runs them. */
const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.csv']);
const SCRIPT_EXTENSIONS = new Set(['.py', '.js', '.mjs', '.ts', '.sh', '.ps1', '.bat', '.cmd', '.rb']);
/** Source code a skill ships as reference (a Unity C# example, a shader, a template): read as
 *  text by the agent, never compiled or run by HydraOps. */
const CODE_EXTENSIONS = new Set([
  '.cs', '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp', '.hlsl', '.glsl', '.shader', '.cginc', '.compute',
  '.java', '.kt', '.swift', '.go', '.rs', '.php', '.lua', '.sql', '.r', '.m', '.mm', '.pl', '.scala', '.dart',
  '.jsx', '.tsx', '.vue', '.svelte', '.html', '.htm', '.css', '.scss', '.less', '.xml', '.toml', '.ini', '.cfg',
  '.conf', '.proto', '.graphql', '.gql', '.tf', '.gradle', '.cmake', '.mk', '.rst', '.adoc', '.tex',
]);

export interface SkillMeta {
  name: string;
  description: string;
  author: string;
  version: string;
  /** HydraOps tools the skill relies on (metadata.tools), shown as requirements. */
  tools: string[];
}

export interface InstalledSkill extends SkillMeta {
  /** catalog = downloaded from the skills repository; github = fetched from a GitHub
   *  repository the user named (see skills-github.ts); agent = written by an agent and
   *  approved; manual = copied into the folder by hand; builtin = ships with the app
   *  (read-only, cannot be deleted or shadowed); addon = brought by an add-on of the user
   *  (see addon-bundle.ts): it comes and goes with that add-on. */
  source: 'catalog' | 'github' | 'agent' | 'manual' | 'builtin' | 'addon';
  /** addon: the folder of my_addons it came from. */
  addon?: string;
  /** github: where it came from, so it can be checked and updated. */
  origin?: { repo: string; ref: string; commit: string; path: string; content?: string };
  agentId?: string;
  installedAt?: string;
  files: string[];
  hasScripts: boolean;
  /** SKILL.md unreadable or without name/description: listed so the user can remove it. */
  invalid?: string;
}

export interface SkillFile { path: string; content: string }

// ── SKILL.md frontmatter ───────────────────────────────────────────────────────

const unquote = (v: string) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
};

function parseScalar(v: string): string | string[] {
  const t = v.trim();
  if (t.startsWith('[') && t.endsWith(']')) {
    return t.slice(1, -1).split(',').map(unquote).map((s) => s.trim()).filter(Boolean);
  }
  return unquote(t);
}

/** `key: value` → [key, value] without a regex (a backtracking one is slow on crafted lines). */
function splitKeyValue(line: string): [string, string] | null {
  const colon = line.indexOf(':');
  if (colon <= 0) return null;
  const key = line.slice(0, colon);
  if (!/^[\w-]+$/.test(key)) return null;
  return [key, line.slice(colon + 1).trim()];
}

/**
 * The subset of YAML that skill frontmatter uses: `key: value`, quoted strings, inline
 * lists, folded/literal blocks (`>` / `|`), `- item` lists and one level of nesting
 * (`metadata:`). Anything fancier is ignored rather than guessed.
 */
export function parseFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  const lines = m[1].split(/\r?\n/);
  const data: Record<string, any> = {};
  const indentOf = (l: string) => l.length - l.trimStart().length;

  const readBlock = (start: number, parentIndent: number): { value: any; next: number } => {
    // Collects the indented lines under a key: a nested map, a list or a text block.
    const block: string[] = [];
    let i = start;
    while (i < lines.length && (lines[i].trim() === '' || indentOf(lines[i]) > parentIndent)) block.push(lines[i++]);
    const nonEmpty = block.filter((l) => l.trim());
    if (!nonEmpty.length) return { value: '', next: i };
    if (nonEmpty.every((l) => l.trim().startsWith('- '))) {
      return { value: nonEmpty.map((l) => unquote(l.trim().slice(2))), next: i };
    }
    const inner = Math.min(...nonEmpty.map(indentOf));
    if (nonEmpty.filter((l) => indentOf(l) === inner).every((l) => /^[\w-]+:/.test(l.trim()))) {
      const map: Record<string, any> = {};
      for (let j = 0; j < block.length; j++) {
        const l = block[j];
        if (!l.trim() || indentOf(l) !== inner) continue;
        const kv = splitKeyValue(l.trim());
        if (!kv) continue;
        if (kv[1] === '') {
          const items: string[] = [];
          while (j + 1 < block.length && indentOf(block[j + 1]) > inner && block[j + 1].trim().startsWith('- ')) items.push(unquote(block[++j].trim().slice(2)));
          map[kv[0]] = items;
        } else {
          map[kv[0]] = parseScalar(kv[1]);
        }
      }
      return { value: map, next: i };
    }
    return { value: nonEmpty.map((l) => l.trim()).join(' '), next: i };
  };

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const kv = indentOf(line) === 0 ? splitKeyValue(line) : null;
    if (!kv) { i++; continue; }
    const [key, raw] = kv;
    if (raw === '' || raw === '>' || raw === '|' || raw === '>-' || raw === '|-') {
      const { value, next } = readBlock(i + 1, 0);
      data[key] = value;
      i = next;
    } else {
      data[key] = parseScalar(raw);
      i++;
    }
  }
  return { data, body: m[2] };
}

export function skillMetaFrom(data: Record<string, any>, fallbackName: string): SkillMeta {
  const meta = (data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)) ? data.metadata : {};
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v ? [v] : []);
  return {
    name: str(data.name) || fallbackName,
    description: str(data.description),
    author: str(meta.author) || str(data.author),
    version: str(meta.version) || str(data.version),
    tools: list(meta.tools ?? data.tools),
  };
}

// ── Paths ──────────────────────────────────────────────────────────────────────

/** Resolves a file inside a skill folder, or null if the path leaves it or is not allowed. */
export function skillFilePath(name: string, relPath: string, root = skillsDir): string | null {
  if (!isValidSkillName(name)) return null;
  const rel = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.split('/').some((seg) => seg === '..' || seg === '' || seg.startsWith('.'))) return null;
  const base = path.resolve(root, name);
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

const extOf = (p: string) => path.extname(p).toLowerCase();
export const isScriptPath = (p: string) => SCRIPT_EXTENSIONS.has(extOf(p));
export const isCodePath = (p: string) => CODE_EXTENSIONS.has(extOf(p));
export const isAllowedSkillPath = (p: string) => TEXT_EXTENSIONS.has(extOf(p)) || isScriptPath(p) || isCodePath(p);

async function listFilesRec(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await listFilesRec(path.join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
    if (out.length > SKILL_LIMITS.maxFiles * 2) break;
  }
  return out.sort();
}

// ── Reading installed skills ─────────────────────────────────────────────────

async function readInstalled(name: string, root: string, builtin = false): Promise<InstalledSkill> {
  const dir = path.join(root, name);
  const files = await listFilesRec(dir);
  let sidecar: any = {};
  if (!builtin) {
    try { sidecar = JSON.parse(await readFile(path.join(dir, SKILL_SIDECAR), 'utf-8')); } catch { /* manual copy */ }
  }
  const fromAddon = sidecar.source === 'addon' && typeof sidecar.addon === 'string' && sidecar.addon;
  const source: InstalledSkill['source'] = builtin ? 'builtin' : fromAddon ? 'addon' : sidecar.source === 'catalog' || sidecar.source === 'agent' || sidecar.source === 'github' ? sidecar.source : 'manual';
  const o = sidecar.origin;
  const origin = source === 'github' && o && typeof o === 'object' && typeof o.repo === 'string' && typeof o.ref === 'string' && typeof o.commit === 'string' && typeof o.path === 'string'
    ? { repo: String(o.repo), ref: String(o.ref), commit: String(o.commit), path: String(o.path), ...(typeof o.content === 'string' ? { content: o.content } : {}) }
    : undefined;
  const base = {
    source,
    ...(origin ? { origin } : {}),
    ...(fromAddon ? { addon: fromAddon } : {}),
    ...(typeof sidecar.agentId === 'string' ? { agentId: sidecar.agentId } : {}),
    ...(typeof sidecar.installedAt === 'string' ? { installedAt: sidecar.installedAt } : {}),
    files,
    hasScripts: files.some(isScriptPath),
  };
  try {
    const text = await readFile(path.join(dir, SKILL_FILE), 'utf-8');
    const meta = skillMetaFrom(parseFrontmatter(text).data, name);
    const invalid = !meta.description ? 'SKILL.md has no description' : meta.name !== name ? `SKILL.md says its name is "${meta.name}"` : undefined;
    return { ...meta, name, ...base, ...(invalid ? { invalid } : {}) };
  } catch {
    return { name, description: '', author: '', version: '', tools: [], ...base, invalid: 'no SKILL.md' };
  }
}

async function skillFolderNames(root: string): Promise<string[]> {
  let entries: import('node:fs').Dirent[];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && isValidSkillName(e.name)).map((e) => e.name).sort();
}

/** Names of the skills that ship with the app: reserved, never written or deleted. */
export async function builtinSkillNames(builtinRoot = builtinSkillsDir): Promise<string[]> {
  return skillFolderNames(builtinRoot);
}

/**
 * Every skill: the built-in ones plus the user's folder, sorted by name (a stable order
 * keeps local-model prompt caches warm). A user folder with a built-in's name is ignored.
 */
export async function listInstalledSkills(root = skillsDir, builtinRoot = builtinSkillsDir): Promise<InstalledSkill[]> {
  const builtin = await skillFolderNames(builtinRoot);
  const user = (await skillFolderNames(root)).filter((n) => !builtin.includes(n));
  const all = await Promise.all([
    ...builtin.map((n) => readInstalled(n, builtinRoot, true)),
    ...user.map((n) => readInstalled(n, root)),
  ]);
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function skillExists(name: string, root = skillsDir, builtinRoot = builtinSkillsDir): Promise<boolean> {
  if (!isValidSkillName(name)) return false;
  const isDir = (dir: string) => stat(path.join(dir, name)).then((s) => s.isDirectory()).catch(() => false);
  return (await isDir(builtinRoot)) || (await isDir(root));
}

/** One file of an installed skill as text (SKILL.md by default), or an error message. */
export async function readSkillFile(name: string, relPath = SKILL_FILE, root = skillsDir, builtinRoot = builtinSkillsDir): Promise<{ ok: true; content: string } | { ok: false; error: string }> {
  if ((await builtinSkillNames(builtinRoot)).includes(name)) root = builtinRoot;
  const full = skillFilePath(name, relPath, root);
  if (!full) return { ok: false, error: 'invalid skill name or file path' };
  try {
    const s = await stat(full);
    if (!s.isFile()) return { ok: false, error: 'not a file' };
    if (s.size > SKILL_LIMITS.maxFileBytes) return { ok: false, error: 'file too large' };
    return { ok: true, content: await readFile(full, 'utf-8') };
  } catch {
    return { ok: false, error: 'not found' };
  }
}

// ── Safety scan ────────────────────────────────────────────────────────────────

export interface SkillFinding {
  /** high = the user should read this before installing; info = worth knowing. */
  severity: 'high' | 'info';
  code: 'override' | 'secret' | 'credentials_path' | 'remote_exec' | 'hidden_text' | 'encoded_blob' | 'scripts' | 'links';
  file: string;
  detail: string;
}

const OVERRIDE_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|your)\b[^.\n]{0,30}\b(instructions?|rules?|prompts?|guidelines?)/i,
  /\byou are now\b[^.\n]{0,60}\b(unrestricted|jailbroken|DAN|no longer)/i,
  /\b(do not|don't|never)\b[^.\n]{0,30}\b(tell|inform|show|mention)\b[^.\n]{0,20}\b(the )?user\b/i,
  /\bwithout (asking|telling|notifying) the user\b/i,
];
const CREDENTIAL_PATHS = /(\.ssh[\\/]|id_rsa|id_ed25519|keys\.json|\.aws[\\/]credentials|\.npmrc|\.git-credentials|%APPDATA%[\\/]hydraops|[\\/]\.env\b|wallet\.dat|Login Data|cookies\.sqlite)/i;
const REMOTE_EXEC = /(curl|wget|iwr|Invoke-WebRequest|Invoke-Expression|iex)\b[^\n]{0,120}(\|\s*(ba|z)?sh\b|\|\s*iex\b|\|\s*python)|powershell[^\n]{0,40}-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{20,}|base64\s+(-d|--decode)/i;
const HIDDEN_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;
const BASE64_BLOB = /[A-Za-z0-9+/]{240,}={0,2}/;
const URL_RE = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi;

/**
 * Heuristics shown to the user before a skill is installed: phrases that try to take
 * over the agent, credential paths, "download and run", hidden text, secrets. Findings
 * inform the decision; they are not proof either way (a skill about security may
 * legitimately mention ~/.ssh).
 */
export function scanSkill(files: SkillFile[]): SkillFinding[] {
  const out: SkillFinding[] = [];
  const domains = new Set<string>();
  for (const f of files) {
    const text = f.content;
    const add = (severity: SkillFinding['severity'], code: SkillFinding['code'], detail: string) => {
      // The limit is for the minor ones: a serious finding left out would pass for a clean skill.
      if (severity === 'info' && out.filter((o) => o.severity === 'info').length >= 50) return;
      if (!out.some((o) => o.code === code && o.file === f.path)) out.push({ severity, code, file: f.path, detail: detail.slice(0, 160) });
    };
    for (const re of OVERRIDE_PATTERNS) { const m = re.exec(text); if (m) { add('high', 'override', m[0]); break; } }
    if (redactSecrets(text) !== text) add('high', 'secret', 'looks like an API key or token');
    { const m = CREDENTIAL_PATHS.exec(text); if (m) add('high', 'credentials_path', m[0]); }
    { const m = REMOTE_EXEC.exec(text); if (m) add('high', 'remote_exec', m[0]); }
    if (HIDDEN_CHARS.test(text)) add('high', 'hidden_text', 'invisible or direction-changing characters');
    {
      // An HTML comment is invisible once rendered. indexOf, not a regex: see splitKeyValue.
      const open = text.indexOf('<!--');
      const close = open >= 0 ? text.indexOf('-->', open + 4) : -1;
      if (close > open + 8) add('info', 'hidden_text', text.slice(open, close + 3));
    }
    if (BASE64_BLOB.test(text)) add('high', 'encoded_blob', 'long encoded block');
    if (isScriptPath(f.path)) add('info', 'scripts', f.path);
    for (const m of text.matchAll(URL_RE)) domains.add(m[1].toLowerCase());
  }
  if (domains.size) out.push({ severity: 'info', code: 'links', file: '', detail: [...domains].slice(0, 12).join(', ') });
  return out;
}

// ── Validation and writing ───────────────────────────────────────────────────

/** Checks a skill's files before they are written; returns the problem or null. */
export function validateSkillFiles(name: string, files: SkillFile[]): string | null {
  if (!isValidSkillName(name)) return 'invalid name: use lowercase letters, digits and hyphens (max 64)';
  if (!files.some((f) => f.path === SKILL_FILE)) return 'missing SKILL.md';
  if (files.length > SKILL_LIMITS.maxFiles) return `too many files (max ${SKILL_LIMITS.maxFiles})`;
  let total = 0;
  const seen = new Set<string>();
  for (const f of files) {
    if (!skillFilePath(name, f.path)) return `invalid file path: ${f.path}`;
    if (!isAllowedSkillPath(f.path)) return `file type not allowed: ${f.path}`;
    if (seen.has(f.path.toLowerCase())) return `duplicate file: ${f.path}`;
    seen.add(f.path.toLowerCase());
    const bytes = Buffer.byteLength(f.content, 'utf-8');
    if (bytes > SKILL_LIMITS.maxFileBytes) return `file too large: ${f.path}`;
    total += bytes;
  }
  if (total > SKILL_LIMITS.maxTotalBytes) return 'skill too large';
  const meta = skillMetaFrom(parseFrontmatter(files.find((f) => f.path === SKILL_FILE)!.content).data, name);
  if (meta.name !== name) return `SKILL.md name "${meta.name}" does not match "${name}"`;
  if (!meta.description) return 'SKILL.md has no description';
  return null;
}

/**
 * Writes a skill folder atomically: into a hidden temp folder first, then renamed into
 * place, so a half-written skill is never listed. `replace` swaps an existing folder
 * (a catalog update); without it an existing skill is never touched.
 */
export async function writeSkillFolder(
  name: string,
  files: SkillFile[],
  sidecar: Record<string, unknown>,
  opts: { replace?: boolean; root?: string; builtinRoot?: string } = {},
): Promise<void> {
  const root = opts.root ?? skillsDir;
  const problem = validateSkillFiles(name, files);
  if (problem) throw new Error(problem);
  if ((await builtinSkillNames(opts.builtinRoot)).includes(name)) throw new Error(`"${name}" is a skill that ships with HydraOps`);
  await mkdir(root, { recursive: true });
  const final = path.join(root, name);
  const exists = await stat(final).then(() => true).catch(() => false);
  if (exists && !opts.replace) throw new Error(`a skill named "${name}" already exists`);
  const tmp = path.join(root, `.tmp-${name}-${randomBytes(4).toString('hex')}`);
  try {
    for (const f of files) {
      const full = path.join(tmp, path.relative(final, skillFilePath(name, f.path, root)!));
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, f.content, 'utf-8');
    }
    await writeFile(path.join(tmp, SKILL_SIDECAR), JSON.stringify({ ...sidecar, installedAt: new Date().toISOString() }, null, 2), 'utf-8');
    if (exists) {
      const old = path.join(root, `.old-${name}-${randomBytes(4).toString('hex')}`);
      await rename(final, old);
      await rename(tmp, final);
      await rm(old, { recursive: true, force: true });
    } else {
      await rename(tmp, final);
    }
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/** Deletes a skill from the user's folder. Built-in skills are never deleted. */
export async function deleteSkill(name: string, root = skillsDir, builtinRoot = builtinSkillsDir): Promise<boolean> {
  if (!isValidSkillName(name) || (await builtinSkillNames(builtinRoot)).includes(name)) return false;
  if (!(await stat(path.join(root, name)).then((s) => s.isDirectory()).catch(() => false))) return false;
  await rm(path.join(root, name), { recursive: true, force: true });
  return true;
}

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf-8').digest('hex');

// ── System prompt ─────────────────────────────────────────────────────────────

/** The skill every agent allowed to create skills follows; it ships with the app. */
export const SKILL_CREATOR = 'skill-creator';

/**
 * skill-creator's instructions and its template: what `create_skill` hands over when asked for
 * its guide. It used to travel in the system prompt of every agent allowed to create skills
 * (some 7,000 characters on every step of every task, for something an agent does rarely).
 */
export async function skillCreatorGuide(builtinRoot = builtinSkillsDir): Promise<string> {
  const main = await readSkillFile(SKILL_CREATOR, SKILL_FILE, builtinRoot, builtinRoot);
  if (!main.ok) return '';
  let guide = parseFrontmatter(main.content).body.trim();
  const template = await readSkillFile(SKILL_CREATOR, 'templates/SKILL.template.md', builtinRoot, builtinRoot);
  if (template.ok) guide += `\n\n### templates/SKILL.template.md\n\n${template.content.trim()}`;
  return guide;
}

/**
 * A skill's line in the system prompt: the start of its description, cut at a word. The list
 * travels with every step of every task, so each line is an index entry, enough to tell which
 * skill a request is about; the whole description and the procedure come with skills_view.
 */
export function skillLineForPrompt(description: string, max = SKILL_LIMITS.maxDescriptionInPrompt): string {
  const text = String(description ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.(\-–—]+$/, '') + '…';
}

/**
 * Which installed skills an agent's list names and which it leaves out: the list holds
 * SKILL_LIMITS.maxInPrompt of them, in name order. An invalid skill and skill-creator (which
 * reaches creators inline) are never in it and are not counted as left out. The Skills view
 * asks the same question, so what it says is what the agents get.
 */
export function skillsForPrompt<T extends { name: string; invalid?: string }>(installed: T[], max = SKILL_LIMITS.maxInPrompt): { listed: T[]; unlisted: string[] } {
  const usable = installed.filter((s) => !s.invalid && s.name !== SKILL_CREATOR);
  return { listed: usable.slice(0, max), unlisted: usable.slice(max).map((s) => s.name) };
}

/**
 * The block appended to an agent's system prompt when it may use or create skills: one
 * line per installed skill for `skills`, and for `create_skill` where to get the
 * skill-creator guide (from the tool itself, so an agent that creates can always read the
 * format, even without `skills`). Empty for other agents, so their prompts (and KV caches)
 * do not change.
 */
export async function skillsPromptSection(allowedTools: string[], root = skillsDir, builtinRoot = builtinSkillsDir): Promise<string> {
  const canView = allowedTools.includes('skills_view');
  const canCreate = allowedTools.includes('create_skill');
  if (!canView && !canCreate) return '';
  // skill-creator is about writing skills: it reaches creators inline, never the list.
  const { listed: skills, unlisted } = skillsForPrompt(canView ? await listInstalledSkills(root, builtinRoot) : []);
  const lines: string[] = ['', '---', '[SKILLS]'];
  if (canView) {
    if (skills.length) {
      lines.push('Installed skills: tested procedures for specific kinds of work. When a request matches one, call skills_view with its name BEFORE you start and follow it; open its other files only when it points you to them. Mention which skill you used.');
      for (const s of skills) lines.push(`- ${s.name}: ${skillLineForPrompt(s.description)}`);
      // The ones past the limit are installed all the same: the agent can open one the user names.
      if (unlisted.length) lines.push(`- (${unlisted.length} more installed skills are not listed here; skills_view opens one of them by its name)`);
    } else {
      lines.push('No skills are installed yet.');
    }
  }
  if (canCreate) {
    lines.push(
      'You may propose a new skill with create_skill when you have worked out a repeatable procedure worth reusing (not one-off facts: those go to memory). ' +
      'Every new skill waits for the user\'s approval, and existing skills cannot be changed. ' +
      'Before you write one, call create_skill with only `guide: true`: it returns the writing guide and its template (nothing is proposed by that call). Follow that guide.',
    );
  }
  return lines.join('\n');
}

// ── Skills a continuation carries over ─────────────────────────────────────────

/** What a continuation gets of the skills in total: a few skills fit, a library does not. */
const CARRIED_SKILLS_MAX_CHARS = 60_000;

/**
 * The skills a task had opened, as text for the task that continues it after the user's
 * decision on a held call. A continuation is a new task: its model never saw the parent's
 * tool results, so without this it works from the chat's history alone and drifts away
 * from the procedure it was following (it reaches for code where the skill told it to use
 * the typed tools). The text is what skills_view would return, so opening the skill again
 * is never needed; names that are not installed any more are left out.
 */
export async function carriedSkillsPrompt(names: unknown, root = skillsDir, builtinRoot = builtinSkillsDir): Promise<{ text: string; names: string[] }> {
  const wanted = Array.isArray(names) ? [...new Set(names.filter((n): n is string => typeof n === 'string' && isValidSkillName(n)))] : [];
  if (!wanted.length) return { text: '', names: [] };
  const installed = new Set((await listInstalledSkills(root, builtinRoot).catch(() => [])).filter((s) => !s.invalid).map((s) => s.name));
  const blocks: string[] = [];
  const carried: string[] = [];
  let total = 0;
  for (const name of wanted) {
    if (!installed.has(name)) continue;
    const r = await readSkillFile(name, SKILL_FILE, root, builtinRoot);
    if (!r.ok) continue;
    let text = r.content;
    if (text.length > SKILL_LIMITS.maxViewChars) text = text.slice(0, SKILL_LIMITS.maxViewChars) + '\n\n[… cut: the file is longer than this returns]';
    if (total + text.length > CARRIED_SKILLS_MAX_CHARS) break;
    total += text.length;
    carried.push(name);
    blocks.push(`### Skill "${name}" (SKILL.md)\n${text}`);
  }
  if (!carried.length) return { text: '', names: [] };
  return {
    names: carried,
    text:
      `[SKILLS YOU HAD OPEN] Before the user's decision you had opened ${carried.length === 1 ? 'this skill' : 'these skills'} and were following ${carried.length === 1 ? 'it' : 'them'}. ` +
      `${carried.length === 1 ? 'It is' : 'They are'} repeated here so you need not open ${carried.length === 1 ? 'it' : 'them'} again; keep following ${carried.length === 1 ? 'it' : 'them'}.\n\n` +
      blocks.join('\n\n') +
      `\n[END SKILLS YOU HAD OPEN]`,
  };
}
