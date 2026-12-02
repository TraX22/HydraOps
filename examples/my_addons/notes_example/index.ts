// Notes (example): a template for an add-on of your own. Each tool shows one thing:
//
//   notes_search    a tool that only reads what is yours            (class "neutral")
//   notes_save      a tool that waits for your approval, every time (class "approve")
//   notes_export    a tool that leaves a file for you in the chat
//   notes_earlier   a tool that looks at what the agent did in earlier tasks
//
// The classes are declared in addon.json, not here: HydraOps reads them before running any
// of this code. The manual explains each part: docs/en/17-developing-addons.md.
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";

interface Note { title: string; text: string; savedAt: string }

// Where the notes are kept: the add-on's own data folder, which HydraOps gives it. NOT
// beside this file (an add-on's folder is replaced when it is updated, and its code runs
// from a copy) and not the user's home (a server installation cannot write there).
// The second argument of `execute` is the context HydraOps gives a tool; `context.hydra`
// is what it offers an add-on's code.
const notesFile = async (context: any): Promise<string> => path.join(await context.hydra.dataDir(), "notes.json");

async function readNotes(context: any): Promise<Note[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(await notesFile(context), "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return []; // no file yet: no notes
  }
}

// What a tool is: a name, a description the model reads to decide when to call it, the
// arguments it takes (a zod schema; describe each one), and the function that runs.
export const notesSearch = {
  name: "notes_search",
  description: "Searches the user's notebook and returns the notes that contain the words given. Use it before answering a question the notebook may cover.",
  schema: z.object({
    words: z.string().describe("Words to look for, in a note's title or text. Empty returns the latest notes."),
  }),
  execute: async ({ words }: { words: string }, context: any) => {
    const notes = await readNotes(context);
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = notes.filter((n) => wanted.every((w) => `${n.title} ${n.text}`.toLowerCase().includes(w)));
    if (!found.length) return notes.length ? "No note has those words." : "The notebook is empty.";
    // A tool returns text. For structured data, return JSON: the model reads it as it is.
    return JSON.stringify(found.slice(-10), null, 2);
  },
};

// Declared "approve" in addon.json: when the agent calls it, HydraOps does not run it. It
// shows you a card in the chat with the tool's name and these arguments; this function runs
// only once you approve. Nothing here asks for that: the class does.
export const notesSave = {
  name: "notes_save",
  description: "Adds a note to the user's notebook. The user is asked to approve every note before it is saved.",
  schema: z.object({
    title: z.string().min(1).max(120).describe("A short title."),
    text: z.string().min(1).max(4000).describe("The note itself."),
  }),
  execute: async ({ title, text }: { title: string; text: string }, context: any) => {
    const notes = await readNotes(context);
    notes.push({ title, text, savedAt: new Date().toISOString() });
    await fs.writeFile(await notesFile(context), JSON.stringify(notes, null, 2), "utf8");
    return `Saved "${title}". The notebook has ${notes.length} note(s).`;
  },
};

// The context also has what belongs to this task. `filesDir` is the task's own folder; a file written there and reported with
// `addResultFile` appears in the chat under the agent's answer, to open or download.
export const notesExport = {
  name: "notes_export",
  description: "Writes the whole notebook to a Markdown file and leaves it for the user in the chat.",
  schema: z.object({}),
  execute: async (_args: Record<string, never>, context: any) => {
    const notes = await readNotes(context);
    if (!notes.length) return "The notebook is empty: there is nothing to export.";
    if (!context?.filesDir || !context.addResultFile) return "This task has no folder to leave a file in.";
    const body = notes.map((n) => `## ${n.title}\n\n${n.text}\n\n_${n.savedAt}_\n`).join("\n");
    await fs.mkdir(context.filesDir, { recursive: true });
    const file = path.join(context.filesDir, "notebook.md");
    await fs.writeFile(file, `# Notebook\n\n${body}`, "utf8");
    // kind: "file" | "image" | "video" | "audio" | "model". The chat shows each its own way.
    context.addResultFile({ absPath: file, kind: "file", size: (await fs.stat(file)).size });
    return `Exported ${notes.length} note(s) to notebook.md. The file is shown to the user under your answer: do not paste its content.`;
  },
};

// `searchPastTasks` looks through the tasks THIS agent finished before (the agent is fixed by
// HydraOps: a tool cannot read another agent's). Each hit has a date, the request and an excerpt.
export const notesEarlier = {
  name: "notes_earlier",
  description: "Looks through this agent's earlier tasks for the words given, to find something worth writing in the notebook.",
  schema: z.object({ words: z.string().min(2).describe("Words to look for in earlier tasks.") }),
  execute: async ({ words }: { words: string }, context: any) => {
    if (!context?.searchPastTasks) return "Earlier tasks cannot be searched from here.";
    const hits = await context.searchPastTasks(words, 5);
    if (!hits.length) return "No earlier task has those words.";
    return hits.map((h: any) => `- ${h.date}: asked "${String(h.prompt).slice(0, 120)}" — ${String(h.excerpt).slice(0, 200)}`).join("\n");
  },
};
