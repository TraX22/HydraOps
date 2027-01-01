import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { INSTRUCTIONS_FILE, MEMORY_FILE, pgit } from "./core.js";
import { detectKinds, hasGitignore } from "./init-gitignore.js";

// What the first commit of a folder that is not a repository yet would take, counted before
// the user asks for it (see init-gitignore.ts).

export interface FirstCommitCount {
  /** Files the first commit would take; null when Git could not count them in time. */
  files: number | null;
  /** The count stopped early: there are more. */
  more: boolean;
  /** The entries of the folder's root that hold the most of them. */
  top: { name: string; files: number }[];
}
export interface InitPreview {
  hasGitignore: boolean;
  /** The kinds told from the folder, when it has no .gitignore: the ones a .gitignore is offered for. */
  kinds: { id: string; title: string }[];
  /** As the folder is now. */
  plain: FirstCommitCount;
  /** With the offered .gitignore written first. */
  withGitignore?: FirstCommitCount;
}

/** Above this, the screen says the first commit is a large one and names what weighs most. */
export const FIRST_COMMIT_LARGE = 2000;

/**
 * Count what "git add -A" would take in `folder`, as Git itself decides it (.gitignore files,
 * the user's own excludes), plus `extra` patterns. Git works from an empty repository kept in
 * a temporary folder and only reads the user's: nothing is written there.
 */
async function countFirstCommit(folder: string, scratch: string, extra: string[]): Promise<FirstCommitCount> {
  const list = path.join(scratch, `exclude-${extra.length}`);
  await writeFile(list, [`/${INSTRUCTIONS_FILE}`, `/${MEMORY_FILE}`, ...extra].join("\n") + "\n", "utf-8");
  const r = await pgit(folder, ["--git-dir", path.join(scratch, "repo"), "--work-tree", folder, "ls-files", "--others", "--exclude-standard", `--exclude-from=${list}`, "-z"], { user: true, timeoutMs: 45_000 });
  if (r.code !== 0) return { files: null, more: false, top: [] };
  // Output that was cut for its size does not end where a name ends.
  const more = r.out.length > 0 && !r.out.endsWith("\0");
  const names = r.out.split("\0");
  names.pop();
  const by = new Map<string, number>();
  for (const n of names) {
    const at = n.indexOf("/");
    const head = at > 0 && at < n.length - 1 ? n.slice(0, at) + "/" : n.replace(/\/$/, "/");
    by.set(head, (by.get(head) ?? 0) + 1);
  }
  const top = [...by.entries()].filter(([name]) => name.endsWith("/")).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, files]) => ({ name: name.slice(0, -1), files }));
  return { files: names.length, more, top };
}

export async function initPreview(folder: string): Promise<InitPreview> {
  const has = await hasGitignore(folder);
  const kinds = has ? [] : await detectKinds(folder);
  const scratch = await mkdtemp(path.join(os.tmpdir(), "hydraops-init-"));
  try {
    const made = await pgit(scratch, ["init", "--quiet", "--bare", path.join(scratch, "repo")], { user: true, timeoutMs: 20_000 });
    if (made.code !== 0) return { hasGitignore: has, kinds: kinds.map(({ id, title }) => ({ id, title })), plain: { files: null, more: false, top: [] } };
    const plain = await countFirstCommit(folder, scratch, []);
    const withGitignore = kinds.length ? await countFirstCommit(folder, scratch, kinds.flatMap((k) => k.lines)) : undefined;
    return { hasGitignore: has, kinds: kinds.map(({ id, title }) => ({ id, title })), plain, ...(withGitignore ? { withGitignore } : {}) };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
