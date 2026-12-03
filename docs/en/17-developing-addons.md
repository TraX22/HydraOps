# Developing add-ons

This page is for whoever wants to build something on HydraOps: a tool of your own, a link to a service you use, a connection with the skill that says how to use it. It is written to be read by a person or by an agent: an agent with `hydraops_docs` can open it and help you write the add-on.

[Add-ons & MCP](./08-addons.md) is the user's side: installing, switching, keys. This page is the author's.

## What an add-on can bring

An add-on is a folder in `my_addons/` with an `addon.json` that says what it brings. Any mix of these:

| It brings | Declared as | You write |
|---|---|---|
| Tools the agents can call | `tools` | Code, in `index.ts` |
| A service its code calls with a key | `services` | Nothing more: HydraOps puts the key in |
| A connection (an MCP server) | `connection` | Only the declaration |
| Skills | `skills` | Markdown, in `skills/<name>/SKILL.md` |
| A page of its own, opened from its card | `page` | HTML, CSS and JavaScript, in `ui/` |

An add-on with a connection or skills and no tools has no code at all.

## Start from the template

[`examples/my_addons/notes_example`](https://github.com/TraX22/HydraOps/tree/main/examples/my_addons/notes_example) is a small notebook made to be copied. Each of its four tools shows one thing from this page.

1. Copy the folder into `my_addons/`, in the data folder of your installation. To make it yours, rename the folder and change `name` in `addon.json` to the same name.
2. In the **Add-ons** view press **Reload**. The add-on gets a card with its tools.
3. Give an agent the tools: in **Agents → Tools**, add a line with the tool's name, or with what its tools start with (`notes` grants every `notes_…` tool).
4. Ask the agent to use one.

## The work cycle

- **Edit, then Reload.** Saving a file does nothing by itself. Reload reads `my_addons/` again; a task that starts afterwards runs the new code, with nothing to restart.
- **Read the card when it does not load.** A folder that fails gets a card marked **Not loaded** with the reason: the runtime's own message with file and line, a tool that `addon.json` does not name, a name another tool already has.
- **Try it in the chat.** Ask the agent to call the tool and say what it returned. An error your code throws reaches the agent as the tool's failure, and it tells you.
- **Write TypeScript that only needs its types removed** (no `enum`, no constructor that declares fields), and import nothing but `zod`, what Node.js brings and your own files. See [Code that works on every installation](./08-addons.md#code-that-works-on-every-installation).

## A tool

```ts
import { z } from "zod";

export const notesSearch = {
  name: "notes_search",                      // lower case, digits and "_"; unique in the installation
  description: "Searches the user's notebook and returns the notes that contain the words given.",
  schema: z.object({                         // the arguments; describe each one
    words: z.string().describe("Words to look for."),
  }),
  execute: async ({ words }: { words: string }, context: any) => {
    return "what the agent gets back";       // text; for structured data, JSON.stringify(...)
  },
};
```

- **`description`** is what the model reads to decide when to call the tool. Say what it does and when to use it.
- **`execute`** returns text. A very long result is kept whole and the agent is given a digest it can read further from, so return what is useful, not everything you have.
- **`context`**, the second argument, is what HydraOps gives the tool for this task: see [What a tool receives](#what-a-tool-receives).
- Every tool, yours included, goes through the security guard: arguments that name credential paths or internal addresses are blocked, and secrets are redacted from results.

Every tool the code exports must be named in `addon.json` with its class:

```json
"tools": {
  "notes_search": "neutral",
  "notes_save": "approve"
}
```

## What each class means

The class is how you tell HydraOps what a tool does. It decides when the user is asked.

| Class | The tool | What HydraOps does |
|---|---|---|
| `neutral` | Computes, or reads what is already the user's | Runs it |
| `read` | Brings in text written by someone else (a page, a feed, an inbox) | Runs it, hands the result to the agent marked as data and not instructions, and from then on treats the task as having read outside content |
| `acts` | Changes or sends something | Runs it. In a task that has read outside content, holds it for the user's approval |
| `both` | Reads outside text and acts | Both of the above |
| `approve` | Acts, and must never run unasked | Holds every call for the user's approval |

Why `acts` is asked only sometimes: a page the agent read may carry instructions meant to make it act. Before reading anything from outside, the agent is doing what you asked. The user can set an agent to **Trusted**, which stops those cards; a tool declared `approve` asks anyway.

In [plan mode](./06-chat.md#plan-before-doing) the agent has only the tools that read (`neutral` and `read`).

## Recipes

### Ask the user before acting

Declare the tool `approve`. There is nothing to program: the class does it.

```json
"tools": { "notes_save": "approve" }
```

When the agent calls it, the function does not run. The user sees a card in the chat with the tool's name and the arguments, and **Approve** and **Reject**. The agent is told the call is waiting, tells the user what it proposed, and ends its turn. On Approve the function runs with those arguments, and the agent continues with the result; if it fails, the agent is given the error.

So write the arguments for a reader: a `title` and a `text` say what will be saved; an opaque blob does not.

### Keep data between tasks

```ts
const dir = await context.hydra.dataDir();   // an absolute path, made if it is not there
await fs.writeFile(path.join(dir, "notes.json"), JSON.stringify(notes), "utf8");
```

`hydra.dataDir()` is a folder that belongs to your add-on alone. What is in it survives restarts and updates of the add-on, and goes into the copies of the installation, so keep it small.

Do not write beside your code: the add-on's folder is replaced when it is updated, and the code runs from a copy. Do not write in the user's home: an installation run as a service cannot.

Removing the add-on leaves its data where it is, in `addon_data/<name>/` in the data folder.

### Ask the user for settings

When your add-on needs something only the user knows (a folder, a city, which of a few options), declare it in `addon.json` and HydraOps draws a form for it on the add-on's card:

```json
"settings": {
  "notes_folder": { "type": "folder", "label": "Notes folder", "required": true },
  "units": { "type": "select", "label": "Units", "options": ["metric", "imperial"], "default": "metric" },
  "max_results": { "type": "number", "label": "Results per search", "min": 1, "max": 50, "default": 10 },
  "include_drafts": { "type": "boolean", "label": "Include drafts", "default": false }
}
```

Your code reads the values:

```ts
const { notes_folder, units } = await context.hydra.settings();
if (!notes_folder) return "The notes folder is not set: ask the user to fill it in on the add-on's card.";
```

Each value is the user's, or the setting's `default`, or `null` when it has neither. The types are `text`, `number`, `boolean`, `select` (with `options`) and `folder` (a full path, which HydraOps checks exists on the computer where it runs). `label` and `help` are what the card shows; a `required` setting with no value is pointed out on the card. Up to 12 settings.

A setting is not a place for a key: settings are stored as they are and your code can read them. A key goes in `services`, where HydraOps keeps it encrypted (see the next recipes), and a setting whose name says it holds one (`api_key`, `token`, `password`…) is refused.

### Leave a file for the user

```ts
await fs.mkdir(context.filesDir, { recursive: true });
const file = path.join(context.filesDir, "notebook.md");
await fs.writeFile(file, text, "utf8");
context.addResultFile({ absPath: file, kind: "file", size: (await fs.stat(file)).size });
```

`context.filesDir` is the task's own folder. A file written there and reported with `addResultFile` appears in the chat under the agent's answer, to open or download. `kind` is `file`, `image`, `video`, `audio` or `model` (3D); the chat shows each its own way. Tell the agent in what you return that the file is shown to the user, so it does not paste the content.

### Show a table, a list or a chart

When what a tool found is better seen than read, hand the chat a view as well as the text you return. It appears under the agent's answer:

```ts
context.addResultView?.({
  kind: "table", title: "Prices this week",
  columns: ["Product", "Price", "In stock"],
  rows: [["Tea", 3.5, true], ["Coffee", 4.2, false]],
});

context.addResultView?.({
  kind: "list", title: "Articles found",
  items: [{ title: "Release notes", subtitle: "nodejs.org", text: "What changed…", url: "https://nodejs.org/en/blog" }],
});

context.addResultView?.({
  kind: "chart", type: "line", title: "Visits",          // type: "bar" or "line"
  labels: ["Mon", "Tue", "Wed"],
  series: [{ name: "Site", values: [120, 98, 143] }],     // one number per label; up to 6 series
});
```

HydraOps draws them with its own components: a view is data, never HTML, and a link opens only when it is `http` or `https`. A table shows up to 200 rows and a list 50 items; what is left over is counted under the view. A task shows up to 6 views. A view that does not fit (a row that is not a list, a series with fewer values than labels) throws with the reason, so you see it while writing the tool.

The agent still reads only what you return: return the text too, short, and tell it the user already sees the table, so it does not copy it into its answer. Views show in the app's chat, not on Telegram, and not for a call that waited for approval (there `addResultView` is absent, which is why the examples call it with `?.`).

### Put buttons on the card

Some things the user wants to do without asking an agent: sync now, export, clear a cache. Declare them in `addon.json` as `actions`, and the add-on's card in **Add-ons** shows a button for each:

```json
"actions": {
  "sync": { "label": "Sync now", "tool": "notes_sync", "help": "Fetches the notes changed since the last sync." },
  "export": { "label": "Export", "tool": "notes_export", "args": { "format": "md" },
              "confirm": "This writes the whole notebook to a file." }
}
```

A button runs one of the add-on's own tools (one its `tools` names), with the arguments written in `args`, and nothing else: no agent, no model, no tokens. The card shows what the tool returned, and the files it left with `addResultFile` as links to open. Up to 6 buttons.

- **The user pressed it, so the call is not held for approval.** When the tool's class is `acts`, `both` or `approve`, or the button has `confirm`, the card asks "are you sure?" first, in your words when you wrote them.
- **The arguments are yours.** Nothing typed on the card reaches the tool. They are checked against the tool's schema when the button runs; if they do not fit, the card shows the reason.
- **One button of an add-on runs at a time,** for up to 3 minutes. A switched-off add-on, or a tool switched off in **Tools**, does not run.
- The tool is the same one an agent calls: `hydra.fetch`, `hydra.settings()` and `hydra.dataDir` work the same. `context.addResultView` is not there (the card shows text and files), so call it with `?.`.

### Give the add-on a page of its own

When a form, a table or a button is not enough (a board, an editor, a map of your own data), the add-on can bring a page. Put it in `ui/`, with `ui/index.html` as the entry, and declare it in `addon.json`:

```json
"page": { "title": "Notes board" }
```

The add-on's card then has an **Open** button, and the page fills the app's main area. It talks to HydraOps with one helper, `_hydra.js`, served next to your files:

```html
<!-- ui/index.html -->
<link rel="stylesheet" href="style.css">
<ul id="list"></ul>
<script src="_hydra.js"></script>
<script src="app.js"></script>
```

```js
// ui/app.js
const r = await hydra.call("notes_list", { query: "tea" });   // { ok, text, files }
const notes = JSON.parse(r.text);
hydra.onTheme((t) => { /* "light" or "dark": also set as data-theme on <html> */ });
```

`hydra.call` runs one of the add-on's own tools with the arguments the page gives, checked against the tool's schema, and gives back what the tool returned. It rejects with an Error when HydraOps refuses the call or the user cancels it.

The page runs apart from everything else:

- **In a sandboxed frame,** with scripts only. Its origin is empty: it does not see the user's session, the app's storage or the page around it, and the API refuses any request from it.
- **It connects nowhere.** It is served with a policy that lets it load only its own files under `ui/` (no inline scripts, no files from other sites) and blocks `fetch`, WebSocket and beacons. When the page needs the web, its tools go out with `hydra.fetch`, to the services the add-on declares.
- **It calls only the add-on's own tools.** A tool whose class is `acts`, `both` or `approve` asks the user first, in a dialog HydraOps draws outside the frame, showing the tool and the exact arguments. The page can neither draw nor press it.
- **If the page sends its frame to another address,** HydraOps closes it and says so. A page can always navigate its own frame, and no policy prevents that. What it could carry away is what its own tools gave it, which the add-on's code already has.

Write the page's text with `textContent`, not `innerHTML`: a note may contain anything. Up to 4 calls run at once, and the page is served only while the add-on is switched on. The files of `ui/` are shown with the rest of the code when the add-on is installed.

### Look at what the agent did before

```ts
const hits = await context.searchPastTasks("invoice march", 5);
// [{ taskId, date, prompt, excerpt }]
```

It searches the finished tasks of the agent that is running the tool, and only that agent's.

### Call a service that needs a key

Name the service in `addon.json` and call `context.hydra.fetch("name", "/path")`. The user types the key on the add-on's card; your code never holds it. See [A service with a key](./08-addons.md#a-service-with-a-key-services).

### Use a third-party library

An add-on cannot install npm packages: it imports `zod`, what Node.js brings and its own files. A small library can still come with it, copied into the add-on's folder. It is then one of the add-on's own files, and whoever installs the add-on sees it whole in the preview, like the rest of the code.

```
my_addons/
  my-addon/
    index.ts
    lib/
      slugify.mjs          the library's file, as its author published it
      slugify.LICENSE.md   its license
```

```ts
import slugify from "./lib/slugify.mjs";
```

- **JavaScript or TypeScript only.** A library with compiled parts (a database driver, an image codec) does not work this way.
- **Its imports come too.** If the library imports another package, copy that one as well and point the import to its file; otherwise the add-on is not installed and the preview says which import is missing.
- **Any of the usual forms loads:** an ES module (`.mjs`, or `.js` with `export`), or a CommonJS file (`module.exports`). Rename a `.cjs` file to `.js`: an add-on brings `.ts`, `.js`, `.mjs`, `.json` and `.md` files.
- **Not minified.** A library squeezed into one long line still loads, but nobody can read it in the preview. Copy the readable build when there is one.
- **Its license.** Keep its notice beside it, and check that the license lets you redistribute it.
- **It is yours to keep.** Nothing warns you when the library gets a fix: updating it is a new version of your add-on. Prefer small libraries you can read, and copy only what you use.
- **It counts toward the add-on's size:** 40 files, 256 KB a file, 1 MB in all.

### Bring a connection and the skill that explains it

Declare `connection` and `skills` in `addon.json`; no code is needed. See [A connection and skills in an add-on](./08-addons.md#a-connection-and-skills-in-an-add-on). A skill is how you tell an agent *when and how* to use your tools: [Skills](./09-tools.md#skills-know-how-for-the-agents) has the format.

## What a tool receives

The second argument of `execute`:

| | What it is |
|---|---|
| `hydra.fetch(service, path, init)` | A request to a service your `addon.json` declares, with its key put in by HydraOps |
| `hydra.dataDir()` | Your add-on's own data folder |
| `hydra.settings()` | The values the user gave on the add-on's card |
| `filesDir` | This task's folder, for files the task produces |
| `addResultFile({ absPath, kind, size })` | Shows a file of that folder to the user in the chat |
| `addResultView(view)` | Shows a table, a list or a chart under the agent's answer |
| `searchPastTasks(words, limit)` | The running agent's earlier tasks that match |
| `agentId` | Which agent is running the tool |

These are the ones to build on. The context carries other fields that HydraOps' own tools use; they are not described here because they may change.

## Let an agent write it

An agent can write an add-on for you. Give it the tool `create_addon` (in **Agents → Tools**, a line `create_addon`) and ask for what you need: "make me a tool that rolls dice", "I want you to be able to read my reading list at this address".

- The agent first reads this page (the tool hands it over), then writes the add-on and proposes it.
- **Nothing is installed on its say-so.** You get a card in the chat with what the add-on is, each tool and what it does, the services it calls, and **every file, whole**. It is code that will run on your computer: read it before approving.
- **Approved, it is installed switched off**, like one from the catalog. You switch it on in the Add-ons view and give an agent its tools. Its card says which agent wrote it.
- A proposal that could never be installed (a package an add-on cannot have, a file type it does not bring) goes back to the agent with the reason, and you are not asked anything.
- To change it, ask the agent: it proposes the whole add-on again as a newer version, with a new card. An agent can replace only add-ons an agent wrote; one you copied in or installed from the catalog or GitHub is never touched. Every version an agent writes comes back switched off, whatever it changes: you switch it on again once you have read it.

## What an add-on cannot do yet

Better to know before starting:

- **Add a chat command** (like `/plan`). An add-on adds tools the agent decides to call; the commands are the application's.
- **Add a model provider.** The providers are the application's.
- **Run by itself before or after a task**, to add context or store something without the agent calling a tool. Today a skill is the way to tell the agent to call your tool at the right moment.
- **Install npm packages** other than `zod`. A small library can come copied into the add-on instead: see [Use a third-party library](#use-a-third-party-library).
- **Draw its own interface.** An add-on has its card, the approval card and the files it leaves in the chat.

## Sharing an add-on

- **From GitHub.** Put the add-on's folder in a public repository, at its root or in any folder: whoever wants it pastes the repository's address in **Add-ons → From GitHub**, reads all of it and installs it. It is marked "Not verified by HydraOps", and it is installed at the commit they read.
- **In the catalog.** Propose it to [HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills) with a pull request; what enters is reviewed. Its README has the rules.
- **Raise `version`** with every change: it is how an installation knows there is something new. An update that adds a tool, a service, a connection or a skill, or changes what one does, leaves the add-on switched off until its user switches it on.
- Whoever installs it reads every file first, and it is installed switched off. Write it to be read.
