# Chat

The **Main Chat** is where you talk to your agents and where everything's results show up: direct messages, scheduled tasks, generated images and videos.

## Sending a task

Type and send. The system assigns the task to an agent and its reply arrives in the channel signed by it. No need to wait: you can send several tasks in a row and each arrives when it finishes.

In an **agent's chat**, the task is for that agent. In the **main chat**, unless you name one (`@luna …`, or the name first), a fast model reads the message and picks the best-fitting agent from the **role** each `agent.md` declares and its worker type: code to the coder, images to the illustrator, video to the video maker, and everything else to whoever's role fits best. It uses the default model unless you choose another in **Config → Main chat routing model** (a fast one is best: it only hands the message out; with an API model, that message is sent to that provider). If the model does not answer, tasks are dealt out in turns.

**Editing a message.** Hover one of your messages, press the pencil, change the text and save (Ctrl+Enter; Esc cancels). The message goes out again as if you had just typed it: the old exchange, reply included, leaves the chat and the agent answers the new text. A task still waiting in the queue is just rewritten. What the earlier run already did (a file saved, a message sent) is not undone, and it still counts in Stats.

## Attachments

The **📎** clip attaches files to the message. You can also **drag files onto the chat** (a frame shows where to drop them) or **paste a copied image** with Ctrl+V in the message box, a screenshot for instance. Each file can be up to 1 GB; while it uploads you see how far it has gone, and the × cancels it:

- **Images** (PNG, JPG, WebP…) — if the agent's model has vision, it truly sees them; handy for "what does this screenshot say?" or "describe this photo".
- **Documents** (text, Markdown, code, JSON…) — their content is handed to the agent along with the message. Of a long one it gets only the start.
- **Any other file** (a video, a ZIP, an installer…) — the agent cannot open it: it gets its name and size, and can pass it to a connection that takes it, for instance uploading it to Google Drive. An image over 20 MB is treated the same.

Each connection has its own limit, usually a smaller one: Gmail takes 25 MB per message, and Google Drive needs gwscli to go past 7 MB (see [Tools](09-tools.md#4-large-files)). Attachments stay on your computer, and go into a backup when you ask it to include the files.

## Text to copy

When an agent writes something for you to paste somewhere else — a prompt, a command, a message to send — it puts it in a framed block with a **copy** button in its top right corner, apart from its own comments. The button copies exactly what is in the frame. If a reply came without the frame, ask for it ("give it to me in a code block"); the copy icon under each reply copies the whole reply.

## Diagrams in replies

The chat renders Markdown, and since v0.1.21 also **Mermaid diagrams**: when an agent replies with a ` ```mermaid ` code block, it shows up as a real diagram (flowcharts, sequences, pies, timelines…), in HydraOps' own colours in both the light and the dark theme. Click a diagram to open it full screen (click again or Esc to close). Agents already know it's available; you can also ask for one explicitly ("draw me a flowchart of..."). If the diagram is malformed, its code is shown as-is instead of breaking.

## Generated images and video

Results from image and video agents appear inline in the chat. Click an image to see it full size, and every result has its **download** button.

## Files a task brings

When a tool brings an image or a video into a task (what a [ComfyUI](./09-tools.md) workflow saved, or a picture a connection's tool returns on the spot, such as a Unity or Blender capture or a browser screenshot), it appears under the reply as a card with its name, its size and a preview: click an image to see it full size, play a video in place, and use the card's button to **download** the file. Those files stay at hand for the agent in that conversation: the next request can be about them ("now remove its background", "send that model to Blender"), and the agent's tools open them by the path shown, without you attaching them again.

## 3D models

When a task delivers a 3D model (a GLB file, for instance one generated with [ComfyUI](./09-tools.md)), a card appears under the reply with its name, size and triangle count. Nothing is downloaded until you ask:

- **View in 3D** loads the model and opens the viewer inside the message. Drag to rotate, use the wheel to zoom and right-click to move.
- The viewer's buttons go back to the **initial view**, draw the **mesh** over the model and **enlarge** it over the window (Esc shrinks it back). Enlarged, a panel shows the model's triangles, vertices, textures and size.
- **Download** saves the file; it works without opening the viewer.
- **To Blender** opens the model in your Blender: it is imported into the scene you have open, inside a new collection named after the file, and nothing of yours is removed. It needs the BlenderLab [connection](./09-tools.md) given to an agent, and Blender open on this computer with the connection's add-on started. No model takes part and it costs no tokens: the app sends Blender one fixed import, and the card tells you whether it arrived.

The model is drawn in an isolated frame and with a 3D library that ships with the app, so it works offline and a file cannot reach anything else in the app. Very large models (over 400 MB) are offered for download only.

## Handy shortcuts

- **Double-click an agent's avatar** in the chat → opens its profile in the Agents view. It works in a project too, on the agent's card and on its messages: the profile then has a second button, next to the one that opens the agent's chat, that takes you back to that project's tab.
- From an agent's profile, the **💬** button brings you back to the chat with it.

## History

The channel history is kept across sessions, with its attachments and results. Generated and uploaded files live in the data folder (`storage/`), so you can also reach them from your file explorer.

The chat shows the **last 30 days** of each channel, and the agent gets the **last 20 exchanges** of those days as context: you can come back on Monday to "the sites you suggested on Friday". Messages older than a day reach the agent with their date, so it treats them as an earlier conversation. With a local model the past conversation it receives is shorter (a size limit, not a number of messages), so its context does not fill up with old replies. For something it should keep for good, ask it to remember it (see [agents](./05-agents.md)).

## What the agent is doing

While an agent works, the line under the dots shows **what it is doing** and for how long: "Searching “…”", "Reading cppreference.com/…", "Opening the skill deep-research", "Waiting for your approval"… Between tools it says "Thinking…". **show steps** lists everything it has done in that task so far, handy in long research to see what it searched and read. The reply's text appears when it is done.

## The task vault

A whole web page, an hour-long transcript or a long list of issues does not fit in a model's working memory; until now each tool cut its result (a page at 4,000 characters) and whatever fell off was gone: a long research task ended up "remembering" the first screen of everything it read. Now **every long result is kept whole** in the task's vault and the agent gets a digest: the beginning of the text, the index of its sections and a `[vault #3 · 42 KB]` marker. When the result is a **list** (a search, a feed, posts, what a connection's service returns), the agent gets every item instead of the beginning: whole up to about 6,000 characters, and above that each item shortened, with its title and its link; a very long list arrives in parts, and the agent is told how many items are left. With **`vault_read`** it keeps reading (the whole document, one section, one item of a list or from a given point) and with **`vault_find`** it searches what it stored for a word. While it works, the progress row shows **vault: 7** (how many documents it has stored so far).

On a long task, what it has already read does not fit whole in the model's working memory. So before each step, the **oldest** results beyond the budget (about 90,000 characters; 40,000 with a local model; `HYDRA_TOOL_CONTEXT_CHARS` changes it) are **compacted**: the conversation keeps one line with the vault number and how to read them again; nothing is lost. So that findings survive that, the agent has **`vault_note`**: it writes down figures, quotes and conclusions with their `#n`, and a note is never compacted ("Noting: …" in "show steps"). A task that continues another one, after an approval or carrying out a plan, starts with the notes of the one before. A task that carries out a plan (`/plan`) starts with the documents the agent already read while planning, without fetching them again.

The vault lives in `storage/results/<task>/vault/` and is removed after **24 hours**: enough to come back to a task the next day without piling up. What the agent reads back from the vault keeps its origin: a document that came from outside (a page, a search) arrives marked as outside data, just as it did the first time, while re-reading something that did not (the state of your own application, say) does not mark the task (see [Security](./13-security.md)). An installed **skill** is the exception to the digest: the agent always gets its full text.

## Plan before doing

For a big, costly or hard-to-undo request, put **`/plan`** in front: *`/plan research the idle game market in Argentina and make a short video to promote Idle Miner`*. The agent enters **plan mode**: it only has the tools that **read** (search, open pages, skills, GitHub lookups); sending, saving to memory, delegating, creating issues or skills and generating images or video **are not available** at that point — it is not just an instruction. It looks around as far as needed and hands you a **plan card**: the goal, the numbered steps with the tools each one uses (orange for the ones that act or cost, like generating a video) and the agent a step is delegated to, and the questions worth settling first.

With the card you have four ways to go:

- **Approve and run**: the task that does the work is created, with the full tools. The security rules still apply: if it reads outside content on the way, sensitive actions are held as usual.
- **Edit**: the plan becomes text. Drop a step, reorder them or add a detail, and approve *that* version.
- **Ask for a revision**: say what you would change without worrying about how it fits. The agent, still unable to act, returns the **next version in the same card**: steps marked *new*, *changed* or *removed*, and a note on **what the change implies** for the rest. The **v1 · v2 · v3** chips jump to each version.
- **Discard**: nothing runs.

While the chat's last message is a plan waiting for your OK, **what you type is taken as a revision** of it; the *Send as a new request* link sends it as a normal task. On Telegram the plan arrives with **▶ Approve / ✕ Discard**; editing and revising happen in the app.

## Stopping a task

While an agent is working, a **Stop** button sits next to the "typing" dots. Press it and the task is **Cancelled** at once: the worker aborts the model call (a cloud model stops generating and billing output; your local model frees the GPU), no reply is saved and the agent is available again. It also works on tasks still queued behind another one: they are skipped when their turn comes. The `/cancel` command (or `/stop`) stops whatever is running in the chat where you type it, and works the same from Telegram.

What a tool already did before you stopped it is not undone: a message sent to Telegram, a note saved to memory or a task delegated to another agent carry on. For image and video agents the worker stops waiting for the render and discards the result, but what was already requested from the provider may still finish (and be billed): those services offer no cancellation.

## Sources

When an agent searches the web or opens pages to answer you, **Sources · N** shows up under its reply. Expand it to see the real addresses its tools used: **●** marks pages the agent opened, **○** the ones that came up in a search. The same addresses stay in the conversation's memory, so a later "give me the link" gets the real one instead of one rebuilt from memory. Agents also follow the rule of never calling a link "verified" unless they opened it in that same turn.

## Links

Links in a reply open in your system's browser when you use the desktop app, or in a new tab when you use HydraOps from a browser. The desktop app can also open them in [its own browser](#the-browser-panel), beside the chat. The app window itself never navigates to another site.

Before a link leaves the app, a small balloon next to it asks: it shows the full address, with the site in bold, and **Cancel**, **Open in HydraOps** (desktop app only) and **Accept**. **Accept** opens it in your system's browser. **Open in HydraOps** opens it in a new tab of the browser panel; from another view, such as the manual or a project, the app goes to the chat, which is where the panel is. As with any page you are looking at there, agents may read that tab unless you switch its eye off. Escape, a click elsewhere or scrolling cancel it; Enter accepts. This goes for every link to another site (replies, their sources, the manual), not for the app's own pages and files.

A link with a dotted underline and a yellow warning triangle is one the agent **did not open or see** in this conversation: it may exist, but it came from the model's memory. Check it before trusting it.

## Safe content

What an agent writes is shown as Markdown, never as live HTML: before it is painted, every reply goes through a filter that removes scripts, forms, embedded frames, styles and anything that could run code or pose as part of the app. Images load only when HydraOps itself serves them; an image from another site appears as a link (🖼), so opening it is your call and viewing a reply never makes requests to third parties. This matters because an agent that reads web pages can be manipulated by what those pages say.

## The browser panel

In the desktop app, the globe button at the top right of the chat opens a browser beside it: real Chromium tabs (the one bundled with the app), with an address bar, back and forward, and a button to open the page in your system browser. Sessions persist: sign in once and the site stays signed in. Drag the panel's left edge to resize it. Links a page wants to open in a new window open as a new tab here; the panel never grants a page the camera, the microphone, your location or notifications.

Each tab has an eye. It says whether an agent may read that tab: the tab you are looking at is readable while the panel is open; the others are hidden unless you switch them on, so a page you keep open in the background is not read by a task you did not ask about it. Passwords, the contents of fields and cookies never reach an agent.

Agents read the panel with `browser_read` (what you see: title, address, the visible text, the links, a screenshot if asked): say "read this page" and the agent gets what the panel shows, including pages `fetch_url` cannot reach, like a site you are signed in to or an app rendered with JavaScript. What it read counts as outside content, like a fetched page, so a sensitive action right after waits for your approval; and the reply lists the page under **Sources** with a *browser* mark. To navigate the panel an agent uses `browser_open`, which always waits for your approval: the card shows the exact address and whether it goes to the current tab or a new one, because the panel browses with your sessions. With `browser_act` an agent can also click, type into a field, pick an option, submit a form or scroll, naming the element by what you see (the button's text, the field's label), never by code. Every action waits for your approval: the card says what it will do, on which element and the exact text it will type; when you approve, the panel opens, the element is highlighted for a moment and the action runs with real input events. Password, card and file fields are never touched, and only the readable tab is acted on. Like any tool, an agent uses them only if its tool list grants `browser_read`, `browser_open` and `browser_act` (Agents → tools).

In server mode (the interface in a plain browser) there is no panel: it needs the desktop app.

## What's new

After every update a **What's new** tab shows up in the chat with what the new version brings: what was added, improved and fixed. If you skipped versions it lists all the ones you missed, newest first. The notes are in English and ship inside the app, so they show without internet too.

Close the tab with the **×** or **Got it** and it stays away until the next update. To read it again at any time, type `/whatsnew` in the chat box.
