/**
 * update-check.ts — what stands in the way of updating an installation from source.
 *
 * The update checks out the new release's tag over the clone. What that would lose is a
 * change to a file the application ships: those stop the update, by name. A file of the
 * user's own that Git does not track (an add-on, a note, a folder of data a later version
 * starts to keep in the clone) is not touched by the checkout, so it stops nothing; if the
 * new release happens to bring a file of that same name, Git refuses the checkout itself
 * and the installation stays on the version it had.
 */

/** The arguments of the `git status` this reads: tracked files only, one per line. */
export const STATUS_ARGS = ["-c", "core.quotepath=false", "status", "--porcelain", "--untracked-files=no"];

/** How many files the answer names; the rest are counted. */
export const NAMED_FILES = 5;

/** The path of one `git status --porcelain` line (the new one, of a rename). */
function pathOf(line: string): string {
  let p = line.slice(3);
  const arrow = p.indexOf(" -> ");
  if (arrow >= 0) p = p.slice(arrow + 4);
  if (p.length > 1 && p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.trim();
}

/** The application's files the user changed, from the output of `git status` with STATUS_ARGS. */
export function changedAppFiles(statusOut: string): { files: string[]; more: number } {
  const all = statusOut
    .split(/\r?\n/)
    .filter((l) => l.length > 3 && !l.startsWith("??") && !l.startsWith("!!"))
    .map(pathOf)
    .filter(Boolean);
  const unique = [...new Set(all)];
  return { files: unique.slice(0, NAMED_FILES), more: Math.max(0, unique.length - NAMED_FILES) };
}
