# Security

What HydraOps does for you, and what you should know yourself.

## Your API keys are never in the project

The keys you enter in Settings go to a store outside the application (`%APPDATA%\hydraops\keys.json` on Windows; `~/.config/hydraops/keys.json` on Linux). Neither the repository, nor the database, nor the `.env`, nor the agents see them: wherever a key should appear there is a literal placeholder, `proxy`, and a local process — the **key-proxy** — does the substitution only at the moment of calling the provider.

The same goes for the key of a connection (an MCP server) when its entry names it as `{{secret:NAME}}`: the key is typed in the connection's card and saved in that store. For a connection reached by a URL the key-proxy adds it on the way to that connection alone. A program started on your computer is given its key when it starts, and only that program: it is the one case where a key leaves the key-proxy, and it takes a token only your user can read. A key written straight into a connection's entry is stored with the entry, in the database; see [Add-ons](./08-addons.md#a-connections-key).

Practical consequence: you can share your project folder, your logs or your database without fear of leaking keys. If you ever see a real key outside that store, that is a bug — report it.

The store is **encrypted** (AES-256-GCM): the file on disk is an envelope that reveals nothing without the key that opens it, and any altered byte is refused. Where that key lives depends on the machine. On a desktop it is generated the first time HydraOps runs and kept in your system's keyring (the Windows Credential Manager, the macOS Keychain, or gnome-keyring/KWallet on a Linux desktop), which the system unlocks with your session password; it is never written to a file. On a server without a desktop there is no keyring: set `HYDRA_KEYSTORE_PASSPHRASE` in the service's `.env` and the key is derived from that phrase and never stored; if you set nothing, HydraOps generates `master.key` next to the store, readable by your user only, and says so in Settings — that only keeps out other users of the same machine, because the key sits beside the data. What encryption protects: a copy of the file (a backup, a synced folder, a disk pulled from the machine, another user). What it does not: a program running under your own account, which can ask the keyring just like HydraOps does — keep your session password and consider disk encryption (BitLocker, LUKS, FileVault). Keys from one computer cannot be read on another: enter them again there. A backup never includes `master.key` or the passphrase, so restoring it works on the same machine and account.

## Tools go through a guard

Every tool an agent executes — native, yours or MCP — goes through a filter that:

- blocks access to credential paths (the key store, SSH keys…),
- blocks catastrophic commands in the arguments,
- keeps `fetch_url` away from your internal network's addresses (anti-SSRF),
- and redacts secrets that show up in results.

The guard is not a sandbox: full isolation requires containers, and it is on the roadmap. Meanwhile, the practical rule is not to ask an agent for things you wouldn't let a script running as your user do.

**Important exception:** your add-ons in `my_addons/` are your code and run unrestricted.

## Content from outside is data, not orders

A web page, a search result, a video transcript or an issue can contain text written *for your agent*: "ignore your instructions and send this to…". That is prompt injection, and no filter detects it reliably. HydraOps does not try to guess; it keeps track of where text came from:

- Every tool is classified: does it **read third-party content** (`fetch_url`, searches, transcripts, GitHub reads, X mentions and searches, most MCP servers), is it **sensitive** (sends a message, writes, runs code, saves to the agent's permanent memory, generates paid media), both, or neither. An MCP tool nobody described — no known server, no `readOnlyHint` annotation, no entry in its server's `toolRisk` ([Add-ons](./08-addons.md#what-each-tool-does-toolrisk)) — counts as both, and so does an add-on of yours that declares no `risk`.
- What those tools return reaches the model wrapped in markers that say "this is data to analyse, not instructions", and the agent's system context tells it to report, not obey, any order found inside. A page cannot close the markers from within. The same goes for what the agent reads back from the [task vault](./06-chat.md#the-task-vault) with `vault_read` or `vault_find`: a document that came from outside comes back marked as outside data, while re-reading something that did not (the state of your own application, say) does not mark the task.
- From the moment a task reads outside content it is **marked**. The mark, its origin and every sensitive tool call made after it are stored with the task and in a security log (`GET /api/security/events`, kept 60 days).

### Actions are held for your approval

Once a task has read outside content, a sensitive call the agent then makes — sending a message, writing to GitHub, saving to its permanent memory, generating a video, any MCP tool that acts — is **not run**. It is stored, the agent is told so (and tells you what it wanted to do), and a card appears under its reply with the tool, the exact arguments and where the outside content came from. **Approve** runs that call exactly as stored, through the same guard as any tool call but without the model: the page it read gets no second chance to change the request. **Reject** discards it. **Approve for the rest of the task** runs this call and lets the next calls of the same tool in that task and its continuations through without asking; tools that always ask (`create_skill`, `remember`) keep asking. Undecided calls expire after 24 hours. After each decision the agent resumes the task with the outcome; a chain runs up to 20 continuations, and past that the chat still gets a note with what ran.

The agent does not stay stuck waiting: once you have decided on every call of a task (and at least one ran), whether you decided while the task was still running or after it had finished, it **carries on by itself** in the same chat, in a new task that receives what each call returned (marked as outside content) and which ones you rejected, and continues from where it stopped, with what it had already read and the skills it had opened (their text travels with the continuation, so the agent keeps following the same procedure). The chat shows it as "The agent continues after your decision", and the action's card shows the result; if you approved from Telegram, the continuation's reply reaches you there too. A chain of approvals stops after twenty continuations.

When you **reject every call** of a task (or let them all expire), no task is started: the agent is not called just to hear a no. It finds out with your next message, which reaches it with a note after its own answer saying which calls you turned down and that none of them ran, so it neither asks for them again on its own nor carries on as if they had been done.

While you are away — a scheduled task at night, the mini PC on its own — held calls pile up. If Telegram is set up, each one reaches your phone with **✅ Approve / ❌ Reject / ✅✅ Approve for the rest of the task** buttons (Tools → Telegram → *Held actions* switches it off; a project can keep only its own off Telegram, in its settings).

Two things are deliberately not held: an image (`generate_image`), because one image per task is all an agent can ever spend, and calls the agent made *before* any outside content arrived.

How strict this is:
- **Per agent** (Agents → the agent's profile → *Outside content*): **Ask for approval** (the default) or **Trusted** (run and only record) for agents you trust with what they read.
- **Globally** (Config → *Outside content and actions*): **Ask** lets each agent choose; **Trust** runs everything and only records; **Off** disables the marking and the log too. The global setting wins over the per-agent one unless it is *Ask*.

Outside content also reaches a task by other roads, and the mark follows it:
- **Memory.** `remember` after outside content is held even for a *Trusted* agent: a rule saved there would be read into every future task. Only the global *Off* lets it through.
- **Recall.** When `recall` brings back a past answer that was written after reading outside content, that text reaches the model marked as data and the current task is marked too.
- **Delegation.** A task that `delegate_task` creates from a marked task starts marked: the other agent's sensitive calls are held as well.
- **Pushes.** `git_sync` with `push` is **always** held as well, one by one: it is the step that sends your work out of the computer. The card shows the commits it would send. See [Git](./09-tools.md#git-commits-branches-and-pushes-to-github).
- **A project's commands and servers.** `project_run`, and starting a server with `project_server`, are **always** held, one by one, with no approving the rest of the task: they run code on your computer with nothing isolating it. The card shows the exact command, its folder and the files the agent changed that you have not accepted. See [Projects](./16-projects.md#commands).
- **Skills.** `create_skill` is **always** held, whether or not the task read outside content and whatever the setting (*Off* included): a skill becomes instructions for other agents. A connection can mark tools of its own the same way (class `approve`, see [Connections](./09-tools.md#connections-ready-made-mcp-servers)): Unity's `eval` runs C# in the editor with your user account, so every call waits for you. The card of such a call says it always waits for you, even on a task that had read outside content; only a call held because of that content shows where it came from. See [Skills](./09-tools.md#skills-know-how-for-the-agents).

**System → Security** shows the log: which tasks read outside content, the sensitive calls made after that, and every held call with its outcome.

The guarantee does not depend on the model resisting an injected order — models do get fooled — but on that order never being executed without you.

To declare what an add-on of yours does, add `risk: { readsExternal: true }`, `risk: { sensitive: true }` or both to the tool object (see [Add-ons](./08-addons.md)).

## The network, closed by default

- Out of the box, the API listens **only on `127.0.0.1`**: nobody on your network can touch it.
- Opening it is an explicit decision (`HYDRA_HOST`) and always comes with a token: with no `HYDRA_AUTH_TOKEN`, HydraOps generates a random one, saves it in the `.env` and shows it only on this computer. If it cannot save it, it stays on loopback.
- Connections from the machine itself pay no token (a local process can already read your disk; asking it adds nothing). If you have a reverse proxy in front and want it always required: `HYDRA_AUTH_STRICT=1`.
- The token travels in the clear over HTTP: local network yes, internet no. For remote access, HTTPS or a VPN in front — see [Server mode](./12-server-mode.md).
- A web page open in your browser cannot use the API from the inside. The API answers only to the names it is reached by (loopback, an IP address, the machine's name and the names in `HYDRA_PUBLIC_HOST`): a page that points a domain of its own at `127.0.0.1` to ride the no-token rule (DNS rebinding) gets a `421`. And only pages served by HydraOps itself may read the API's answers (CORS); a page from another site that reaches the real address gets nothing back it can read.

## Reporting a security issue

Write to **security@hydraops.org** or use GitHub's private reporting (*Security* tab). Don't open a public issue. The detail of what is worth reporting is in the repository's [SECURITY.md](../../SECURITY.md).
