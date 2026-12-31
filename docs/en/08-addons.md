# Add-ons & MCP

Tools are what separate an agent that *answers* from one that *does*. HydraOps has three kinds, all managed from the **Add-ons** view.

![The Add-ons view: native, custom and MCP servers](../img/en/addons.png)

Every add-on is a card that starts **folded** to its name and the first line of what it does. A card with more to show (a longer description, a field for its key) has an arrow at the right that opens it; what you open stays open.

## Native add-ons

They ship with the application. Today they are:

- `web_search` — search the web (your own SearXNG when you have one, then DuckDuckGo, no key needed). DuckDuckGo answers automated searches with a CAPTCHA after very few in a row; the agent is then told the search was **blocked**, not that there were no results, so it goes on with another search tool if you gave it one, or says so instead of answering from memory. What to set up is in [When web search is blocked](./09-tools.md#when-web-search-is-blocked).
- `brave_search` — search with the Brave API; the key is pasted on its card and travels through the key-proxy.
- `perplexity_search` — ask Perplexity (Sonar): searches the web and returns a reasoned answer with cited sources; the key is pasted on its card and travels through the key-proxy.
- `fetch_url` — download and read a page. The site's menu, banner and footer are left out; when the menu was most of the page (an index), the agent is told so and can ask for the page with it.
- `browser_read` — read the page open in the browser panel beside the chat (desktop app): what the user sees, sessions included. `browser_open` navigates the panel to an address and `browser_act` clicks, types, selects, submits or scrolls on it, both with the user's approval. See [Chat](./06-chat.md#the-browser-panel).
- `youtube_transcript` — transcript of a YouTube video, no key needed.
- `comfy_workflows` — the workflows you saved in your own ComfyUI: it lists them, prepares one to run (a copy, with the files you attached uploaded, their pixel size noted, and placed in its inputs, and two common defects of saved workflows repaired: a number stored as text, and an invisible line separator inside a text, which some official templates carry and the ComfyUI connection cannot read; it also tells the agent which values come from another node, such as a width fed by a resolution selector, so the number written in that field is not reported as the one used; and it lists the models the workflow's loaders declare, as official templates ship them with their folder and download link, reading the file each loader is set to load now, also when that choice was made on a subgraph's panel, and saying which ones your ComfyUI does not have) and brings back what a job saved; its "set" writes values on that copy by address (a prompt, a seed, a crop region), also those on a subgraph's panel, where the official templates keep the prompt, the size and the seed, and which the agent gets listed with their addresses when the workflow is prepared; it keeps intact the values the ComfyUI connection's own set_workflow_slot would drop. It works next to the ComfyUI connection, which runs the workflow, and reaches ComfyUI through the address set in that connection (see [Tools](./09-tools.md)). A generation that takes long is not waited for: the agent tells you it is running and ends its reply; ask later whether it finished and it collects the result, or tells you how long it has been going and offers to cancel it. The last job each agent launched is remembered, so the question needs no id, even if the task that launched it was cut short. When the result is an image and the agent's model sees images, the agent is shown it (a lighter copy; your file is the original) and checks it against what you asked before it reports. It also makes a **new workflow** when you ask for one that none of your saved ones is ("make me a workflow that uses this checkpoint with this LoRA"): with "create" the agent writes the nodes and their connections, and the tool checks every node, input, connection and model file against your ComfyUI (a model you named that is not installed is reported, with the installed names closest to it, and nothing is swapped in), then writes the workflow in the format ComfyUI's interface opens, with the nodes laid out left to right. The agent tries it once, and "save" stores it in your ComfyUI, in your list of workflows, under the name you asked for or one it tells you. A saved workflow of yours is never replaced: a name that is taken is refused.
- `comfy_download_model` — downloads a model a workflow needs into the folder your ComfyUI reads for that kind of model, which ComfyUI itself reports: it works with any install (portable, desktop, git, another disk, extra model paths) without telling HydraOps where it is. Only https and only `.safetensors` or `.gguf` files (formats that cannot run code when loaded), never over an existing file, and only for a ComfyUI on this computer. Every download waits for your approval; it runs in the background, and `comfy_workflows` ("downloads") tells how far it got. For a model the workflow declares, the agent uses the link that comes in the workflow itself. Hugging Face and Civitai links use the token or key you stored in [Tools](./09-tools.md): a gated Hugging Face model (once you accept its terms on its page) and a Civitai model behind a sign-in download too, the key going only to that site and never to the server the file comes from. A Civitai model marked adult is not downloaded while adult content is blocked. An agent that has this tool no longer gets the ComfyUI connection's `download_model`, which writes into comfy-cli's own folder and refuses when the connection has an address set.
- `image_edit` — plain edits of an image of the task, an attachment or a file an earlier reply of the conversation left, with no GPU: its size and the subject's bounding box, crop, flip, rotate, resize, trim the plain background away, make a flat background transparent (a sprite or a logo becomes a PNG with alpha), or compose several images on one canvas (a sheet of views from single pictures, a mirrored profile next to the original, with `equal_heights` so the figures match). The result is saved as PNG in the task's folder, shows up in the chat, and the agent is shown it to check its own work. Nothing outside the task is touched, so it runs without approval.
- `make_pdf` — a document the agent writes in Markdown, as a PDF under its reply with a download button: a report, a manual, a summary to hand over. It is drawn like the chat draws it: headings, lists, tables, highlighted code, Mermaid diagrams, colour emojis and pictures (files of the task, attachments or files an earlier reply left; nothing is loaded from the web). A cover page, a table of contents (on a page of its own, under a heading) and landscape pages are options the agent chooses (when the text fits one page, the title goes at the top of that page instead of on a cover, and no contents page is made, unless you ask for a separate cover page); pages are A4 and numbered, and a line that says only `\newpage` starts a new page. The document's Markdown is saved beside the PDF as a `.md` file, with its own download button: ask for "the same document in landscape" or "with a cover" and the agent prints that file again instead of writing the document a second time, and you can edit the file yourself, attach it and ask for its PDF. The desktop app prints it itself, with its own browser: there is nothing to install. HydraOps as a server, with no desktop app, uses a browser installed on the computer: Edge, Chrome, Brave or Chromium. Either way it prints with no window, on an empty profile of its own and with the network closed. On a Linux server install one (`sudo apt install chromium`) and, for emojis in colour, `fonts-noto-color-emoji`; without a browser the agent says what is missing. `HYDRA_PDF_BROWSER` names the browser to use when it is installed somewhere unusual; with it set, that browser prints in the desktop app too. It writes only in the task's folder, so it runs without approval.
- `connection_file` — sends a file to, or saves a file from, the address a connection's tool gave, and tells the exact size of a file when the service asks for it first: a picture goes up to a service that makes a 3D model of it, and the finished model comes back under the reply, where the viewer opens it. It takes only an address a connection returned in that task, never one from a web page. Sending a file of yours always waits for your approval, and goes only to an address from a tool the connection names, on a host it names: `"uploadTools": ["create_upload"]` and `"uploadHosts": ["files.example.com/uploads/"]` in the connection's entry, next to `toolRisk`, with the tool's name as its server gives it. Each host is the service's storage written out in full (no wildcard, no port), followed by the folder its uploads go under; `"files.example.com/"` means the whole host, for one that is the service's own. Storage that many customers share under one host name always goes with the service's folder: `"s3.us-west-2.amazonaws.com/its-bucket/"`. An agent that is given such a connection gets `connection_file` with it, without adding it to the agent's tools; switched off here, it stays off. A connection from the catalog brings both lists; in one you add by hand you write them, and when one is missing the agent tells you which tool and which host it would need. Saving needs neither. Up to 1 GB.
- `calendar_list`, `calendar_add`, `calendar_update`, `calendar_remove` — the shared calendar (see [Scheduled tasks](./10-scheduled-tasks.md)): the agent reads the agenda, adds a note freely, and schedules an action, changes or removes an entry with your approval.
- `remember` — the agent saves durable notes to its own memory (see [Agents](./05-agents.md)).
- `recall` — the agent searches its past conversations, beyond the recent history.
- `hydraops_docs` — the agent reads this manual, as it ships with the version you have installed: the list of pages, a search by words, and one page or one section at a time. Ask it how to do something in HydraOps and it looks it up instead of answering from memory. In English or Spanish. An agent you created before this tool existed gets it from its `tools.md`, like any other.
- `create_addon` — the agent proposes an add-on it wrote: you read every file on a card in the chat, and what you approve is installed switched off. See [Let an agent write it](./17-developing-addons.md#let-an-agent-write-it).
- `delegate_task` — the agent hands a task to another agent by name; the reply shows up in that agent's chat (see [Agents](./05-agents.md)).

Each card explains what its add-on does, and the integrations with external services (Telegram, GitHub) live in [Tools](./09-tools.md).

All of them go through a **security guard** that blocks credential paths, catastrophic commands and requests to internal networks, and redacts secrets from results. More in [Security](./13-security.md).

## Your add-ons (`my_addons/`)

You can write your own tools: each is a folder inside `my_addons/` (in the data folder) with a small module exporting the tool. They are loaded when HydraOps starts, and whenever you press **Reload** in the Add-ons view: after copying one in or editing it, press it and the add-on is read again, with nothing to restart. Each appears in that view with a card of its own. The folder is yours: nothing the application ships lives in it, and in an installation from source Git ignores it. A commented example to copy is in [`examples/my_addons`](https://github.com/TraX22/HydraOps/tree/main/examples/my_addons), and [Developing add-ons](./17-developing-addons.md) is the guide for writing one: recipes, what a tool receives, and how to share it.

An add-on that does not load is not simply missing: the Add-ons view shows a card for its folder, marked **Not loaded**, with the reason. That is what the runtime said for a syntax error or a package it could not find (with the file and line), a folder without `index.ts` or `index.js`, a module that exports no tool, or a tool that lacks its `name`, `description`, `schema` or `execute`. A tool cannot take the name of one that already exists, native or of another add-on: it is not loaded and the card says so, so an add-on never quietly replaces a tool an agent was granted.

### What an add-on is: `addon.json`

Next to its code, an add-on can have an `addon.json` that says what it is and what it brings:

```json
{
  "schema": 1,
  "name": "home-lights",
  "title": "Home lights",
  "version": "1.0.0",
  "author": "you",
  "license": "MIT",
  "description": "Turns the lights on and off, and says which are on.",
  "tools": {
    "lights_status": "read",
    "lights_on": "acts"
  }
}
```

`name` is the folder's name. `tools` names every tool the code exports, each with what it does: `neutral`, `read` (it brings in text written by third parties), `acts` (it changes or sends something), `both`, or `approve` (every call waits for you).

With that file HydraOps knows what the add-on is before running any of its code, and holds the code to it: a tool the code exports and the file does not name is not loaded, and a tool runs under the class the file gives it, whatever the code says of itself. A file that cannot be used loads nothing of the add-on, and its card says what is wrong.

An add-on without the file still works as it always did, marked "Copied in by hand".

### Code that works on every installation

An installation from source runs an add-on through a TypeScript loader; the installed app runs it as plain Node, which only takes the types out. Two things follow, and HydraOps handles the first for you:

- **Your own files can be imported with or without their extension.** `./lib/words`, `./lib/words.ts`, `./lib/words.js` (the way TypeScript has it written) and a folder by its name (its `index.ts`) all work, on both.
- **Write TypeScript that only needs its types removed.** An `enum`, or a constructor that declares fields (`constructor(private host: string)`), has to be rewritten to run: it works from source and fails in the installed app. Use a `const` object or a union of strings instead of an enum, and declare the fields in the class. An add-on that has them cannot be installed from the catalog or from GitHub: the preview says where.

### A service with a key (`services`)

A tool that calls a service needing a key does not hold the key. The add-on's `addon.json` names the service, and the code asks HydraOps to make the request:

```json
"services": {
  "weather": {
    "url": "https://api.example.com/v1",
    "headers": { "Authorization": "Bearer {{secret:WEATHER_API_KEY}}" },
    "secrets": {
      "WEATHER_API_KEY": { "label": "Weather API key", "helpUrl": "https://example.com/account/keys" }
    }
  }
}
```

```ts
execute: async ({ city }: { city: string }, context: any) => {
  const res = await context.hydra.fetch("weather", "/forecast?city=" + encodeURIComponent(city));
  if (!res.ok) return `The weather service answered ${res.status}.`;
  return JSON.stringify(await res.json());
},
```

`hydra.fetch(service, path, init)` works like `fetch`: `path` is what follows the service's address, `init` the usual method, headers and body, and the answer is the service's own response. The request goes through HydraOps' key-proxy, which puts the key in it.

- **The key is typed on the add-on's card**, under the service, and saved in the encrypted key store. It is never in the add-on's files, in what the tool receives or in its environment, and the agents never see it.
- **It is sent to that address and nowhere else.** A request can go to any path under the service's `url`, never above it or to another host, and a redirect is handed back to the tool instead of being followed. An `Authorization` header or a cookie the code sets itself is dropped.
- **The address must be https**, or plain http to this computer or your local network. A header that authenticates (`Authorization`, `Cookie`) must take its value from a secret: a key written in the file is refused.
- **A service each person runs at home** (a Home Assistant, a NAS) declares `"userUrl": true`: `url` is then where it usually is, and the card has a field for the real address. A key is typed for one address, so after moving the service to another host it is typed again.
- **A key the service works without** is marked `"optional": true`: without it the request goes out with no key.
- Before the key is given, `hydra.fetch` throws an error that names the missing key; a tool that lets it through tells the agent, and the agent tells you.

The preview of an add-on lists its services and the keys they ask for before you install it. An update that adds a service, or points one at another address or changes its headers, leaves the add-on switched off until you switch it on, and a key typed for the old host is not used for the new one.

What this does not do: an add-on is code that runs on your computer as you, and code that sets out to find a key can look for it where you can. The key-proxy keeps the key out of the tool's hands, the model's context, the database and the backups; it does not make untrusted code safe. Read what you install.

### A connection and skills in an add-on

An add-on can bring more than tools written in its own code: a connection (an MCP server) and skills. It can even be only that, with no `index.ts` at all.

```json
{
  "schema": 1,
  "name": "docs-kit",
  "title": "Docs kit",
  "version": "1.0.0",
  "description": "Up-to-date documentation for the agents, and how to use it.",
  "connection": {
    "title": "DocsKit",
    "server": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer {{secret:DOCS_KEY}}" }
    },
    "secrets": [{ "name": "DOCS_KEY", "label": "Docs key", "optional": true }],
    "toolRisk": { "search": "read", "get_page": "read" }
  },
  "skills": ["docs-howto"]
}
```

```
my_addons/
  docs-kit/
    addon.json
    skills/
      docs-howto/
        SKILL.md
```

- **`connection`** is written as a connection of the catalog is: `server` with a `command` (`uvx`, `npx`, `docker` or `unity`) and its `args`, or an https `url` with its `headers`; `secrets` for the keys it takes; `toolRisk` with what each of its tools does. Its `title` is the name it has among the connections, and the line an agent's tools need.
- **`skills`** names folders under `skills/` in the add-on, each with its `SKILL.md` (Markdown and JSON files, one folder of references deep).

HydraOps puts them where connections and skills always are: the connection appears in MCP servers and in Tools → Connections, the skills in Tools → Skills, each marked "From the add-on …". There they work as any other: the connection's key is typed on its card, its variables are filled in, an agent gets it by its line in its tools.

They belong to the add-on, so they follow it:

- **The add-on's switch is for all it brings.** Off, its tools are off, its connection is switched off and its skills are not installed. A newly installed add-on is off.
- **Updating the add-on updates them.** The values you gave the connection's variables and its key are kept; an update that brings a connection or a skill it did not bring, or changes how the connection is started or what its tools do, leaves the add-on off until you switch it on.
- **Removing the add-on removes them**, and forgets the connection's key. They cannot be removed one by one from their own views.
- **Nothing of yours is replaced.** If you already have a connection or a skill of that name that is not this add-on's, yours stays and the add-on's card says its own was not added.

The preview of an add-on shows what it brings before you install it: how the connection is started or where it is, and what a reading of each skill's text finds.

### An add-on's card

Each of your add-ons has one card in the Add-ons view: its name, version, author and license, its tools with what each does, a switch that turns all of them on or off, and which agents have it. The tools HydraOps brings are shown together under their own heading, folded once you have add-ons of your own.

An add-on that asks for **settings** (a folder, an option, a number) shows them as a form on its card; **Save settings** keeps them, and a required one still empty is pointed out. Removing the add-on forgets them. How an add-on declares and reads them: [Developing add-ons](./17-developing-addons.md#ask-the-user-for-settings).

**Remove** deletes the add-on's folder from `my_addons/`. From that moment no agent has its tools: nothing needs restarting. An agent that had it keeps the name in its tools, without effect.

### Reloading without restarting

**Reload**, at the top of your add-ons, reads `my_addons/` again: a folder that is new or whose files changed is loaded afresh, one that is gone loses its tools, and the rest are left alone. Installing, updating and removing an add-on from this view do it by themselves. The app and its workers all follow: a task that starts afterwards has the add-ons as they are now, and one that was already running finishes with the tools it started with.

An add-on is still read only when asked: saving a file does nothing until you press Reload. And what was loaded before stays in memory until HydraOps restarts, since code that has been loaded cannot be unloaded. For add-ons of a few kilobytes that does not matter; if you reload hundreds of times while writing one, a restart gives that memory back.

### Add-ons from the catalog

Below your add-ons, the Add-ons view lists the ones published in the HydraOps catalog. **View and install** opens a preview before anything is written: what the add-on is, each of its tools with what it does, and every file of its code.

- **It is installed switched off.** Its folder is written in `my_addons/` and it is loaded right away, with nothing to restart, but no agent can use its tools until you switch it on in its card. Then add its tools to the agents that should have them.
- **What you install is what you read.** If the catalog changes between the preview and the install, nothing is written and you are asked to look again.
- **Code that cannot load is refused.** An add-on may import `zod`, what Node.js brings and its own files. One that imports anything else, or a file outside its folder, has no install button, and the preview names the import.
- **Your own folders are never replaced.** If `my_addons/` already has a folder of that name that you copied in yourself, the catalog one cannot be installed over it.

When the catalog has a newer version, the add-on's card says so. The preview of an update shows what changes: each tool marked new, changed or the same, and the files that change. If the tools are the same and do the same, the add-on keeps its switch as you left it. If the update brings a new tool, or a tool that does something else than before, the add-on is switched off after updating and you switch it on again once you have read it. Files of the add-on you edited yourself are replaced by an update, and you are asked first.

### Add-ons from GitHub

The same view has a box, **From GitHub**: paste the address of a public repository that has an add-on (its root, or any folder with an `addon.json`) and HydraOps lists the add-ons it finds. Each opens the same preview as one from the catalog, and is installed the same way: loaded right away and switched off.

- **Nobody at HydraOps reviewed it.** The catalog is reviewed before anything enters it. A repository is whatever its owner published. The preview says so, and the installed add-on keeps the mark "Not verified by HydraOps" on its card, next to the repository it came from.
- **It is installed at one commit.** What you read is the repository at the commit the preview shows, and that commit is what is written. A branch that moves on afterwards changes nothing on your computer.
- **Updates are yours to ask for.** **Check for update** on the card asks GitHub whether the add-on's own files changed since. If they did, the update's preview opens, with what changes, at the new commit. A commit somewhere else in the repository is not an update.
- **One name, one origin.** An add-on is installed under the `name` its `addon.json` gives. If `my_addons/` already has one of that name from somewhere else (the catalog, another repository, or copied in by you), it is not replaced: remove it first.

Files of the folder that an add-on cannot bring (pictures, binaries, anything too large) are left out and named in the preview. GitHub allows a limited number of requests an hour from one network without an account; when that runs out, the view says so and it works again later.

Careful: an add-on is code and runs unrestricted, whether you wrote it or installed it. The preview is there so you can read it; install only what you trust.

Tell HydraOps what your tool does by adding a `risk` field to the exported object: `{ readsExternal: true }` if it returns text written by third parties (a page, a feed, an inbox), `{ sensitive: true }` if it acts or sends something out, or both. A tool that declares nothing is treated as both — the safe assumption. See [Security](./13-security.md).

## MCP servers

MCP (Model Context Protocol) is the standard for connecting third-party tools over HTTP. In **Add-ons → MCP servers**, the **Edit JSON** button opens the configuration:

```json
{
  "mcpServers": {
    "duckduckgo": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer {{secret:API_KEY}}" },
      "switch": "on"
    }
  }
}
```

### A connection's key

Do not write a key in that box. Write its **name**, as `{{secret:NAME}}`, where the key goes in a header (`NAME` in capitals, like an environment variable). The connection's card then shows a field for it: what you type there is saved in the encrypted key store, with your other keys, and never in the connection's entry.

- The entry keeps only the name, so the key is not in the database, the backups or the **Edit JSON** box.
- The agents and the workers never have it. A worker reaches that connection through the key-proxy, which adds the key on the way out, to the address the entry gives and to no other; a redirect is handed back, not followed.
- A key belongs to one connection at one address. Rename the connection or point it at another host and it has no key until you type it again: a key is never sent somewhere it was not typed for.
- The address must be `https`. Plain `http` is accepted only for this computer or your local network (a Home Assistant at home); over the internet the key would travel in the clear, so none is kept and the card says so.
- The card says whether the key is set and has a button to remove it. Removing the connection removes its key.
- A connection from the catalog that needs a key declares it the same way, with a link to where you get it. A key the service works without is marked as optional, and without it the request goes out with no key.

**A program started on your computer** (an entry with a `command`) takes its key the same way, named in an argument or in a variable:

```json
{
  "mcpServers": {
    "homeassistant": {
      "command": "uvx",
      "args": ["some-mcp-server", "--token", "{{secret:TOKEN}}"],
      "env": { "API_KEY": "{{secret:API_KEY}}" },
      "switch": "on"
    }
  }
}
```

The difference is in how the key gets there. A program cannot be reached through the key-proxy: it has to be **given** its key. So when HydraOps starts the program, the worker asks the key-proxy for that connection's keys, puts them in the program's arguments or environment, and keeps them nowhere else.

- The key-proxy hands a key over only for a connection that is such a program (never a provider's key, never the key of a connection reached by a URL), and only to a caller that shows a token it writes at each start in a file only you can read. Another user of the machine, or a page in your browser, gets nothing.
- The key belongs to that program: change the command, its arguments, its folder or the names of its variables and the connection has no key until you type it again.
- If the program repeats its own key in an answer, it is taken out before it reaches the model, the task's record or a log.
- An optional key you did not give is left out: its variable is not set, and its argument goes with the flag before it.

What this does not change: **the program itself has the key**, as it must to use it, so install only the ones you trust. And, as with the whole key store, a program running as your own user can read what your user can.

A key you already wrote straight into a header keeps working. To move it, replace it with `{{secret:NAME}}` and type it in the card.

**A server you sign in to with an account** takes no key. Some services (the hosted servers of 3D generators, of design tools, of work apps) ask you to sign in on their own page and give HydraOps a permission in your name. Their entry says so:

```json
{
  "mcpServers": {
    "studio": { "url": "https://mcp.example.com/mcp", "auth": "oauth" }
  }
}
```

The connection's card then shows **Sign in**. It opens the service's page in your browser; you accept there, and the card says **Signed in**.

- HydraOps asks the server where to sign in, registers itself there as an app with no password of its own, and the exchange is protected so that an intercepted answer is useless (PKCE). A server that asks for an app registered by hand is not supported yet, and the card says so.
- While it waits, the card names where you sign in, who gives the permission and which server receives and uses it. When those are not all the connection's own host, the page opens only after you press **Open the sign-in page**: go on only if every one belongs to the service you expect.
- The permission is kept in the encrypted key store and renewed on its own. The agents, the workers and the **Edit JSON** box never have it: as with a key, the key-proxy adds it on the way out, to that connection's address and to no other.
- It belongs to one connection at one address: rename the connection or point it at another host and you sign in again.
- **Sign out here** forgets it on this computer. To end it at the service, use your account there.
- **From another computer** (HydraOps on a server at home, opened from your laptop): after you accept, the browser is sent to an address that starts with `http://127.0.0.1` and the page fails to load. That is expected. Copy the whole address and paste it in the field the card shows.
- What the agent can do there is what your account can do, and a service may charge your account's credits for it. A connection from the catalog marks the tools that spend or change something so they wait for your approval; for one you add by hand, classify its tools in the card.
- An optional `"scope"` names the permissions to ask for, when the service wants them named; without it HydraOps asks for the ones the server lists.

Every server has its own switch, and the view shows its real status as reported by the workers: Connected, Connecting…, Connection error, Timed out, Off.

Servers start connecting **when the app starts**, not with the first task. Each worker connects only the servers its agents use: one that no agent has in its tools is not started. If one did not connect (docker still coming up, the application it drives was closed), it is **retried by itself** on the next task, at most once a minute; and if a server says it lost its connection (you closed and reopened Blender, say), HydraOps restarts it so it reconnects. No need to touch the configuration.

When a connection that is a program on your computer does not start, its card says why: what the program wrote before it went (a package it could not find, an address in use, a wrong option), without the stack trace. Anything in it that is a key is taken out first, the connection's own keys included.

When an agent hands a connection a file the conversation names (an attachment, shown as `storage/uploads/<name>`, or a file this task produced), the connection receives the file's full path on this computer, so it finds it; a connection on another machine receives the name as written.

### Images a tool returns

Some tools answer with a picture: a viewport capture from Blender, a page screenshot from a browser server. If the agent's model can see images (OpenAI, Anthropic and Gemini chat models, and others whose name says so), the picture is shown to it right after the tool result, so it can actually check its work; the two most recent ones stay attached while the task goes on. A model that cannot see images is told plainly that it was not shown the picture, so it does not claim to have looked at it.

With a local model, HydraOps asks the server: llama.cpp's `llama-server` says whether it was started with its multimodal projector (`--mmproj`), and a model picked from LM Studio's list says whether it sees. For a server that does not say, set `LOCAL_LLM_VISION=1` in the `.env` if it takes pictures; `LOCAL_LLM_VISION=0` turns them off whatever the server says. `HYDRA_TOOL_IMAGES=off` turns this off for every model, and `all` forces it on.

### What each tool does (`toolRisk`)

> For the most common servers you do not need to write this by hand: the catalog's [Connections](./09-tools.md) already carry the command and the classification of each tool.

A local server that drives an application of yours (through `command`) is configured here too. HydraOps cannot know what each tool of an unknown server does, so it treats it as the worst case: it **reads third-party content and acts**. With that, as soon as the agent uses two tools of that server in one task, the second is held for your approval (see [Security](./13-security.md)), even if it is only reading. `toolRisk` says what each one does:

`cwd` names the folder the program starts in, for servers that work on an installation or a project they find around them (ComfyUI's own tools look for the ComfyUI they are started inside): without it the program starts where HydraOps runs. Like the arguments, it may carry a `{{VAR}}` filled in from the entry's `env`; a folder that does not exist shows as a connection error with its path.

```json
{
  "mcpServers": {
    "BlenderLab": {
      "command": "uvx",
      "args": ["--from", "git+https://projects.blender.org/lab/blender_mcp.git@2cea8d566dde07fbac28a61d698909d69724e853#subdirectory=mcp", "blender-mcp"],
      "toolRisk": {
        "get_objects_summary": "neutral",
        "get_object_detail_summary": "neutral",
        "get_screenshot_of_window_as_image": "neutral",
        "execute_blender_code": "acts"
      }
    }
  }
}
```

- `neutral`: neither reads third-party content nor acts (your own application's state, the time).
- `read`: brings in third-party content (a page, search results); changes nothing. Marks the task.
- `acts`: changes something (runs code, writes, sends). Held if the task has already read third-party content.
- `both`: both.
- `approve`: every call waits for your approval, whatever the task read and whatever the security setting (code run inside the application, a menu that can do anything). *Approve for the rest of the task* does not cover it.

The name is the tool's as the server publishes it, without the server prefix. Tools you do not list follow the usual rule: a known server, the server's own `readOnlyHint` annotation, or the worst case.

### Tools that take long (`toolTimeoutSeconds`)

A tool call of an MCP server is given 30 seconds to answer. That suits almost every tool; a server whose tools wait on long work (a render, an image or a 3D model being generated) needs more, or every such call is cut short while the work goes on. Set `toolTimeoutSeconds` in that server's entry, from 30 to 3600:

```json
{
  "mcpServers": {
    "MyRenderer": {
      "command": "uvx",
      "args": ["my-render-server"],
      "toolTimeoutSeconds": 900
    }
  }
}
```

It applies to every tool of that server and to no other. A catalog connection that needs it already carries its value.

### A connection that follows the project (`projectFolder`)

A server that drives the project open in a program is started with that project's folder in one of its variables. An entry can say which variable that is, and the file that tells a folder is such a project:

```json
{
  "mcpServers": {
    "MyEngine": {
      "command": "my-engine-mcp",
      "args": ["--project", "{{ENGINE_PROJECT}}"],
      "env": { "ENGINE_PROJECT": "" },
      "projectFolder": { "env": "ENGINE_PROJECT", "marker": "project.engine" }
    }
  }
}
```

In the chat of a [project](./16-projects.md#a-connection-that-follows-the-project) whose folder has that file in its root, the server is started for that folder, apart from the one the rest of the app uses; everywhere else `ENGINE_PROJECT` is the value you wrote. `env` is a variable the entry defines; `marker` is a file by its path inside the folder, with `/` between its parts. Only a server started on this computer takes it. A catalog connection that needs it already carries it.

### A service that works in the background

Some services answer "in progress" at once and expect to be asked again. An agent that asks again right away, with the same call and the same arguments, is made to wait first: 5 seconds before the first repeat, then 10, 20, and 30 from there on, counted from the previous answer. The answer says how long it waited. A call with anything else in between does not wait.

When the repeat brings the same answer, still saying the job is under way, HydraOps keeps asking by itself every 15 to 30 seconds, without the model, and gives the agent the answer once it changes: a ten-minute job costs the agent two or three rounds instead of twenty. Meanwhile the chat's working row shows how far the job is, and cancelling the task stops the wait at once. Only a tool classified as a plain read is asked again this way; a tool that changes something, or one nobody classified, is never called more times than the agent called it. A task waits 15 minutes in all; a job longer than that ends with the agent telling you it is still running.

## Which tools each agent sees

None, until you grant them: a tool — native, custom add-on or MCP server — reaches an agent only if its `tools.md` names it. It's managed with the tag selector in the Agents view (see [Agents](./05-agents.md)); new agents come with `web_search`, `fetch_url`, `remember`, `recall` and `hydraops_docs` already granted. That way your research agent can have a web search tool while your coding agent doesn't.

On top of that, every native add-on has a global switch in this view: turning it off here turns it off for **every** agent, whatever its `tools.md` says.
