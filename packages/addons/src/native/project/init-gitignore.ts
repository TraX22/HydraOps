import { stat, writeFile } from "node:fs/promises";
import path from "node:path";

// What a folder's first commit would take, and the .gitignore a folder of a known kind
// needs before it.
//
// "Make it a repository with the files that are there" commits every file of the folder. A
// folder of a game engine or of a package manager holds thousands of files that the tool
// makes again by itself (Unity's Library, node_modules): with no .gitignore they all go into
// the history, and taking them out later means rewriting it. So the kind of the folder is
// told from a file only that kind has, and its usual .gitignore is offered before the commit.

export interface ProjectKind {
  id: string;
  /** Its name, as the screen shows it. */
  title: string;
  /** Files of the folder's root: one of them there tells the kind. */
  markers: string[];
  lines: string[];
}

export const PROJECT_KINDS: ProjectKind[] = [
  {
    id: "unity", title: "Unity", markers: ["ProjectSettings/ProjectVersion.txt"],
    lines: [
      "/[Ll]ibrary/", "/[Tt]emp/", "/[Oo]bj/", "/[Bb]uild/", "/[Bb]uilds/", "/[Ll]ogs/", "/[Uu]ser[Ss]ettings/", "/[Mm]emoryCaptures/", "/[Rr]ecordings/",
      "*.csproj", "*.sln", "*.slnx", "*.suo", "*.user", "*.userprefs", "*.pidb", "*.booproj", "*.unityproj",
      ".vs/", ".idea/", ".gradle/", ".utmp/",
      "*.apk", "*.aab", "*.unitypackage", "*.pidb.meta", "*.pdb.meta", "*.mdb.meta",
      "sysinfo.txt", "crashlytics-build.properties",
    ],
  },
  {
    id: "godot", title: "Godot", markers: ["project.godot"],
    lines: [".godot/", ".import/", "*.translation", "/android/", ".mono/", "data_*/", "mono_crash.*.json"],
  },
  {
    id: "node", title: "Node.js", markers: ["package.json"],
    lines: ["node_modules/", ".pnpm-store/", "npm-debug.log*", "yarn-debug.log*", "yarn-error.log*", "pnpm-debug.log*", "coverage/", ".cache/", ".next/", ".nuxt/", "*.tsbuildinfo", ".env", ".env.local", ".env.*.local"],
  },
  {
    id: "python", title: "Python", markers: ["pyproject.toml", "requirements.txt", "setup.py"],
    lines: ["__pycache__/", "*.py[cod]", ".venv/", "venv/", "*.egg-info/", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", ".ipynb_checkpoints/", "build/", "dist/", ".env"],
  },
];

const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/** The kinds of project the folder's root shows. */
export async function detectKinds(folder: string): Promise<ProjectKind[]> {
  const out: ProjectKind[] = [];
  for (const k of PROJECT_KINDS) {
    for (const m of k.markers) if (await isFile(path.join(folder, ...m.split("/")))) { out.push(k); break; }
  }
  return out;
}

export const hasGitignore = (folder: string) => isFile(path.join(folder, ".gitignore"));

/** The .gitignore written for these kinds. */
export function gitignoreFor(kinds: ProjectKind[]): string {
  return kinds.map((k) => `# ${k.title}\n${k.lines.join("\n")}\n`).join("\n");
}

/**
 * Write the .gitignore of the folder's kind, when the folder has none and its kind is known.
 * Returns the kinds it was written for; none when nothing was written.
 */
export async function writeKindGitignore(folder: string): Promise<string[]> {
  if (await hasGitignore(folder)) return [];
  const kinds = await detectKinds(folder);
  if (!kinds.length) return [];
  await writeFile(path.join(folder, ".gitignore"), gitignoreFor(kinds), { encoding: "utf-8", flag: "wx" });
  return kinds.map((k) => k.id);
}
