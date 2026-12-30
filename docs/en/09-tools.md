# Tools (integrations)

The **Tools** section in the sidebar connects HydraOps to external services. Don't confuse it with [Add-ons](./08-addons.md): an add-on is a tool the *agents use* (search the web, read a page); a tool in this section is a **connector** that lets you *operate HydraOps from the outside*.

Each tool is a card. The cards start **folded**, showing their name and one line; the arrow at the right of a card opens it to see and change its settings, and what you open stays open. The ON/OFF switch works on a folded card too.

Today there are **Telegram** (talk to your agents from your phone), **[GitHub](#github-one-key-per-agent)** (one key per agent, read only if you say so), **[Git](#git-commits-branches-and-pushes-to-github)** (commits, branches and pushes from the folders you choose), **[Hugging Face](#hugging-face-models-datasets-and-spaces)** (models, datasets and Spaces), **[Civitai](#civitai-models-trigger-words-and-example-settings)** (models, trigger words and example settings), **[Skills](#skills-know-how-for-the-agents)** (the know-how agents read when a task calls for it), **[Connections](#connections-ready-made-mcp-servers)** (apps and services the agents can drive) and **[X](#x-your-accounts-posted-to-with-your-approval)** (your X accounts). Discord, Signal and Reddit appear as "coming soon".

## Telegram: run your agents from your phone

With the Telegram bot you message an agent from your phone and get its reply, just like the chat inside the app.

### 1. Create the bot on Telegram

In Telegram, open a chat with **@BotFather** (the official bot that creates bots) and send `/newbot`. Follow the steps (a name and a username ending in `bot`). When it's done it gives you a **token** like this:

```
123456789:AAF-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

BotFather also gives you the link to your bot (`t.me/YourBot`). Keep it: that's where **you** will type, not in the BotFather chat.

### 2. Configure it in HydraOps

Go to **Tools → Telegram** and:

1. **Paste the token** in the field and press **Save**. The badge turns to "Token set". The token goes to HydraOps' encrypted key store outside the project — never to the repository, the database or any `.env` (see [Security](./13-security.md)).
2. **Pick a default agent** (optional): with one set, plain messages go to that agent without having to name it.
3. **Generate a pairing code** with the button. It's a short number that authorizes whoever uses it.
4. **Enable** the toggle (ON). The bot starts listening within seconds, no restart needed.

### 3. Link your phone

Open **your** bot in Telegram (the `t.me/…` link from BotFather) and send:

```
/start <pairing code>
```

If the code matches, your account is authorized and you can talk to the agents. Anyone who isn't authorized can only try to pair: without a valid code, the bot ignores their messages.

### Commands

The bot uses **the same commands as the app's chat** (see [Commands](./15-commands.md)): `/agents`, `/use <agent>`, `/delegate`, `/tasks`, `/status`, `/remember`, `/recall`, `/crons`, `/cron`, `/pause`, `/resume`, `/run`, `/model`, `/tools`, `/grant`… with their Spanish aliases. Those that only make sense with the interface (`/oneshot`, `/close`, `/profile`, `/lang`, `/theme`) answer with a notice.

| You type | What happens |
|---|---|
| `/<agent> <message>` | Sends a one-off message to that agent (e.g. `/elena summarize this`) and the bot relays the reply. |
| `/use <agent>` | Sets this Telegram chat's active agent. |
| *plain text* | Goes to the active agent (or the default agent). |
| `/help` | Lists every command. |

Code comes back in a monospace frame, so a "hello world" asked of a coding agent reads cleanly on the phone.

### Access control

Since the bot is reachable by anyone who knows its username, access is controlled with an **allowlist** (the Telegram ids allowed to use it) plus the **pairing code**. You can edit the list by hand from the card — add or remove ids — and regenerate the code whenever you want; regenerating it stops the old one from pairing new users.

### Where the bot runs

The bot is just another service in the stack: it starts with the desktop app and with [server mode](./12-server-mode.md). For it to answer around the clock — from your phone, away from home — you'll want HydraOps running 24/7 on a server machine. Like every service, it shows up in the **System** view and writes its log to `storage/logs/telegram-bot.log`.

## Skills: know-how for the agents

A **skill** is a written procedure for one kind of work: how to do in-depth research, how to write a thread for X, how to audit a page's SEO. It is a folder with a `SKILL.md` file (the open [Agent Skills](https://agentskills.io) format, shared with other assistants) and sometimes reference files or templates.

Skills are **global**: installed once and used by every agent allowed to. An agent does not load the full text on every task: it sees only the name and description of each installed skill and opens the right one when a request matches. That keeps the prompt short, which local models notice.

That list holds **120 skills**, in alphabetical order. With more installed, the ones past it are left out: the Skills card says how many on its head, marks each one in its row, and an agent opens one of those only when you name it in your request. Uninstall the ones you do not use to make room.

### Per-agent permissions

Granted in each agent's **Agents → Tools**, like Telegram or web search:

| Tool | What it allows |
|---|---|
| `skills` | Seeing and using the installed skills. |
| `create_skill` | Proposing new skills. |

An agent without `create_skill` cannot create skills, even if it uses the existing ones. Agents with `create_skill` always get the **skill-creator** guide, which is included with HydraOps: it needs no install, cannot be deleted, and teaches them to write a skill in the right format. The **Skills** card shows which agents have each permission, and its **ON/OFF** button turns skills off for everyone.

### Installing from the catalog

The **Available** table reads the official catalog, the public [HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills) repository. Each skill has a **View** button that shows its files and a **safety scan** before you install it: it flags phrases that try to take over the agent, credential file names, "download and run" commands, hidden text, or anything that looks like a key. **⬇ Install** downloads it and checks every file against the catalog's index; if they don't match, nothing is installed. When the catalog has a new version of an installed skill, **Update** appears, and **⟳ Check for updates** asks the catalog again.

Skills are text: HydraOps **never runs** any scripts a skill may include.

### Installing from GitHub

Any public GitHub repository that keeps skills in the same open format (a folder with a `SKILL.md`) is a source too: [Unity's official skills](https://github.com/Unity-Technologies/skills) (paste `https://github.com/Unity-Technologies/skills`), the lists the community maintains, a repository of your own. Paste its address in **Install from GitHub** and press **See what it holds**: the repository, one folder of it, or the `SKILL.md` itself (`https://github.com/owner/repo/tree/main/skills/my-skill`). Nothing is installed yet: HydraOps reads the repository and shows what it holds.

- A repository with many skills lists them with their description, files and size; copies kept for other agents under hidden folders (`.gemini/`, `.codex/`…) are left out, and a skill whose name you already have installed from elsewhere is marked. Pick the ones you want.
- One skill shows the summary: name, description, author and version from its `SKILL.md`, the repository's license and the one the skill declares, the files that will be installed and the ones that will not (an image, a file over the size limit), the **safety scan**, and a warning when the skill was written for an agent with a terminal: in HydraOps the agent translates those commands into the tools of its connections, and the ones that run code wait for your approval. You can read the whole `SKILL.md` before confirming.
- Source code a skill ships (`.cs`, `.cpp`, `.hlsl`, `.js`…) is installed as **read-only text**: the agent can open it as reference; HydraOps never compiles or runs it.

The installed skill keeps its origin: repository, branch or tag, commit and folder. Opening the Skills view asks GitHub, once per repository, whether that folder has moved on. The row always has a button for that skill: **Update**, in green, when the folder has moved on since you installed it; **Up to date** when it has not; **Not checked** when GitHub could not be asked, and then a notice above the table says why and when it answers again. A change elsewhere in the repository does not count. If the repository no longer has the folder, the row says **no longer in the repository**: it was deleted or renamed; your copy keeps working, but it can no longer be updated. Pressing the button asks the repository again; when there is something new it reinstalls the skill from the same place, after the safety scan runs again (if it finds something serious the copy is not replaced: the new version opens for you to read and decide), and otherwise the answer appears under the row ("updated · commit" or "up to date · commit"). When more than one can be updated, the **Update all N** button above the table updates them together; those with something serious are left for you to read one by one. GitHub allows 60 of those questions an hour per computer without a token; a preview spends three, viewing or installing what was just previewed spends none (the answers are kept for a few minutes), and checking the installed ones spends a few per repository, not one per skill.

HydraOps redistributes nothing: the skill comes from its author's repository, under the license the repository and the skill declare, and the preview shows both so you can decide.

### Installing by hand

You can also copy a skill by hand: the whole folder (with its `SKILL.md`) into the skills folder of your data:

| Setup | Folder |
|---|---|
| Windows (installed app) | `%APPDATA%\HydraOps\data\skills\` |
| macOS | `~/Library/Application Support/HydraOps/data/skills/` |
| Linux | `~/.config/HydraOps/data/skills/` |
| From source | `skills/` at the repository root |

The exact path is shown at the bottom of the card. The folder name must match the `name` in `SKILL.md` (lowercase letters, digits and hyphens). Skills copied by hand show as *copied by hand* and are deleted like any other.

### Skills the agents create

An agent with `create_skill` can propose a skill when it has worked out something worth repeating. The proposal **is not saved on its own**: it is held with an **Approve / Reject** card in the chat, in the **Installed** table (marked *awaiting approval*) and, if Telegram is set up, on your phone. Read all of it before approving: it will become instructions for every agent that uses skills.

Skills your agents create stay **on your computer**: they are not uploaded to any repository. An agent cannot change or replace a skill that already exists either.

Skills cannot be edited from the app yet: to change one, edit its `SKILL.md` in the folder, or delete it and install it again.

## Tools on demand

Every call to the model carries the definitions of the tools the agent may use, and with a couple of connections that is tens of thousands of tokens even when the request is one line. So when an agent has **more than 12 tools**, HydraOps does not send the definitions: it sends an index, the name and one line per tool grouped by connection, plus one more tool, `load_tools`, with which the model loads the full definition of the ones it is going to use in its next step.

To spare that loading round in the obvious cases, these start loaded:

- the tools you name in the message, by the connection's name ("Blender", "Comfy") or by the tool's own name ("run workflow");
- the ones the previous task of the same chat ended with loaded, up to 12 (6 with a local model), the ones unused for longest left out first. So a tool stays loaded along a conversation, not only for the message after the one that used it, unless your message names another connection;
- the calls a task resumes after an approval;
- `remember` and `connection_file`, in every task of an agent that has them: the moment to save a note, or to bring into the chat the file a connection delivered as a link, is the very step it comes up, and a model that has to load the tool first tends to skip it.

A loaded tool stays loaded for the rest of the task, called or not: the list of tools is the first thing in every request, and any change to it makes the provider read the whole conversation again at the full price instead of from its cache, which costs far more than a few idle definitions. Loading a tool is itself such a change, so the step after a `load_tools` pays the conversation again; with Anthropic's current models (Opus 4.8 and later, Sonnet 5.5, Haiku 5.5) it does not, because the list stays as first sent and the loaded tool travels inside the conversation, where the cache is kept. The same goes for the tools a task starts with because the previous one used them: they travel inside the conversation too, so a task that starts with other tools than the last one still reads the agent's instructions from the cache. What changes from one task to the next (the tools loaded now, the calendar's next days, the files of the conversation) travels after the task's request for the same reason: placed before the conversation, one changed line of it made the provider read the whole conversation again. The `load_tools` round does not count toward the agent's step limit. Approvals, the injection defense and the result vault work as before: only what the model sees before choosing changes. What each task loaded is kept with its data (`toolsOnDemand`).

It can be turned off in **Settings → Tools on demand** (or with `TOOLS_ON_DEMAND=off`). With 12 tools or fewer nothing changes.

## X: your accounts, posted to with your approval

HydraOps connects to **your own X developer app**, and through it to as many of your X accounts as you like: a project's, a brand's, a personal one. The agents read them and search X with the `x_read` and `x_search` tools, and publish on them with `x_post`. Every post waits for your approval; every read costs money, within a budget you set.

### 1. Your callback page

When you authorise an account, X sends the browser back to a **Callback URI** registered in your app, and X only takes **https** addresses there (not `localhost`, not `127.0.0.1`). HydraOps runs on your own computer, so the callback is a small page you host yourself: it receives the browser and forwards it to the HydraOps on that same computer (`http://127.0.0.1:3000`). It stores nothing and talks to no server; the code it carries is useless without the secret check HydraOps keeps.

Do this once:

1. In **Tools → X** press **Download the page**: you get an `index.html`. Reading this outside HydraOps? The same file is in the repository, [`ui/public/x-callback.html`](https://github.com/TraX22/HydraOps/blob/main/ui/public/x-callback.html) (use GitHub's download button and rename it `index.html`).
2. Publish it on any hosting with https. The example below uses **GitHub Pages**, which is free; any other hosting, free or paid, with its own domain or a free subdomain (Cloudflare Pages, Netlify, Vercel, your own website), works exactly the same: what counts is the final https address.
3. Write down the address where the page opens: that is your **Callback URI**.

With GitHub Pages:

1. Create a **public** repository, for example `x-callback`.
2. Upload the file inside the folders `x/callback/` (so the path is `x/callback/index.html`). Any folder works; this one makes the address easy to recognise.
3. In the repository's **Settings → Pages** choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. After a minute the page is at `https://<your-user>.github.io/x-callback/x/callback/`. That is your Callback URI, with the final slash.

Keep the host from logging full addresses if it lets you: the one-time code travels in the address (it expires in seconds and works only once, but it is better not kept anywhere).

### 2. Create the app in X's portal

X's API is pay-per-use: there is no free tier for new developers, you load credits in the portal and every operation deducts a little (about 0.015 USD per post, 0.20 USD when the post carries a link, 0.005 USD per post read, at the time of writing). One developer account and one balance serve every account you connect.

1. Sign up at [developer.x.com](https://developer.x.com/) with the X account that will own the app, create a project and an app, and load credits. The environment (Development, Staging, Production) is only a label: choose Production for the app you will use.

   ![Creating the app in X's developer console](../img/x-console-create-app.png)

2. In the app's **User authentication settings** choose **Read and write** (or **Read and write and Direct message** if the agents will read and send direct messages; it can be changed later, and the accounts are then connected again), the **Web App, Automated App or Bot** type, put your **Callback URI** from step 1 and a website address (your page's site works), and **save the changes**.

   ![User authentication settings: Web App type and the Callback URI of a GitHub Pages copy of the page](../img/x-console-auth-settings.png)

3. Copy the **Client ID** and the **Client Secret** (shown once).

   ![X shows the Client ID and the Client Secret once (masked here)](../img/x-console-keys.png)

4. In **Tools → X** paste the Client ID, the Client Secret and the **same Callback URI**, character for character (the final slash included), and press **Save**. They go to HydraOps' key store, never to the database or the repository.

The Callback URI saved in HydraOps must be exactly the one registered in the app you took the Client ID from: if they differ, X answers "Something went wrong" when you authorise.

### 3. Connect each account

Press **Connect an account** and tick what the agents will use it for: **Read** (always on: profile, posts, mentions, searches, metrics), **Publish**, **Engage** (like, repost, bookmark, follow, mute, block) and **Messages** (direct messages). HydraOps asks X for the permissions of those uses only, so the account can never be used for anything else, whatever a model says. Then press **Get the link**: open it in a browser **on this computer**, signed in to X as the account you want to connect (switch accounts in X first if another one is open), accept the permissions HydraOps asks for, press **Continue** on your callback page and come back: the account appears in the list within seconds, with its tokens in the key store, refreshed on their own.

When HydraOps runs on a server and your browser is elsewhere, the callback cannot reach it: your callback page shows the address with a **Copy** button, and the card has a field to paste it in. Same result.

Each account's row shows its uses as chips. Switch one off there whenever you like; to add one, the account is **connected again** with that permission ticked (the row offers it), because X grants permissions only at sign-in. **Messages** needs the app at the Direct message level (step 2); otherwise X grants the rest and the card says what was left out. An account can be connected again at any time (its tokens are replaced), and **Disconnect** forgets it.

### 4. Who may use which account

Each connected account lists the agents allowed to use it (to read as it, to post on it), and a new account starts with **nobody**: the tools refuse, on the server side, any account the agent was not given here, so a post cannot land on the wrong brand by a model's mistake. Add agents with the picker on the account's row; the ON/OFF switch at the top pauses every account at once.

### 5. Posting

Give the agent the tools in the Agents view (its tools list, like any other tool; one line `x` gives it all of them) and the account in Tools → X. Then ask it for a post or a thread as you would ask a person: "announce the 0.2 release on the HydraOps account, three posts, the link in the last one". For posting the agent has:

- `x_accounts` lists the accounts it may use, what each was connected for and where its spending stands. With one account, it uses it; with several and a request that does not say which, it asks you; with none, it says so.
- `x_post` publishes one post or a thread (every part a reply to the one before) on one account, with attachments per part: up to 4 images, or one GIF, or one video (the files you dropped into the chat, by name; an MP4 with H.264 video and AAC audio, such as the ones ComfyUI makes). A video is uploaded in pieces and X processes it before the post goes out, so a post with a video takes minutes. The first part may be a **reply** to a post (`reply_to`, its id: the way to answer a mention), **quote** one (`quote`), carry a **poll** (2 to 4 options, 5 minutes to 7 days; no attachments on that part) and say **who may reply** (`reply_settings`: everyone, accounts it follows, mentioned accounts, subscribers, verified). It is held **every time**, whatever the task read: nothing goes out under your name without you. A post for later is scheduled through the calendar: the agent adds an entry that carries the post, you approve it once, and it goes out at that time exactly as shown (see [Scheduled tasks](./10-scheduled-tasks.md#the-calendar)).

The approval card shows the account with its avatar, every part as it will be published with its character count (280 weighted characters, a link counting as 23; 25,000 on an account you marked **X Premium** in the card), the images or the video, what goes with the first part (the post it replies to or quotes, the poll, who may reply), and the estimated cost; so does the Telegram notice. **Approve** publishes and the agent answers with the link; **Reject** drops it and the agent is told. There is no "approve for the rest of the task" for a post: each one asks.

**Replying to other people.** X's API lets an account reply to or quote only its own posts and posts that mention it. So an agent can answer inside your own threads and answer whoever mentions the account (listening for mentions, below, is made for that); for somebody else's post that does not mention you, the agent gives you the text and the link, and you publish it yourself from X. Asked anyway, X answers *You can only reply to or quote posts where you are mentioned or are the author* and nothing is published.

The server publishes only the exact post you approved (same agent, account, parts and extras), once; and it refuses, before anything reaches X, a part that is empty or over the limit, an account the agent was not given, an attachment that is not one of your files or is over X's size (5 MB for an image, 15 MB for a GIF, 8 GB for a video, 16 GB on a Premium account), a video or GIF mixed with other attachments, and anything while the switch is OFF.

### 6. Reading: mentions, posts, profiles and searches

Reading changes nothing on X, so it is not held for approval; but X charges for it, so it is kept in check with money instead. Two tools:

- `x_read` reads as one account: `mentions` (posts that mention it; with `since_id`, only the new ones), `my_posts`, `home` (its timeline), `user` (a profile), `user_posts`, `post`, `metrics` (one of its own posts with the impressions and clicks only the author sees), `thread` (the replies to a post, last 7 days), `quotes`, `likers`, `reposters`, `liked` and `bookmarks` (the last two need **Engage**). It returns 20 items by default; the agent asks for more with `limit`, or continues with `page`.
- `x_search` searches X: `recent` (last 7 days), `all` (the full archive, when your X plan allows it) and `counts_recent` / `counts_all` (how many posts matched per day, hour or minute, without the posts: the cheap way to measure). It takes X's query syntax (`from:`, `to:`, `#tag`, `"exact phrase"`, `-term`, `lang:es`, `is:reply`, `has:media`, `OR`…) and a date range.

Every answer ends with what the call cost and where the money stands. The estimate uses X's published price list: about 0.001 USD per own post or mention, 0.005 USD per other post, 0.010 USD per profile, 0.005 USD per count request; X's portal has the real figure. Two limits apply, both in the card:

- the **read budget per task** (0.50 USD unless you change it): once a task has spent it, further reads are refused and the agent is told to work with what it has, or to ask you;
- the **monthly cap per account**, empty by default: what the account has spent this month (reads and posts) is shown with a bar, and when the cap is reached nothing more goes out as that account until next month or until you raise it.

What comes back from X was written by other people, so it reaches the agent marked as outside content, like a web page: a mention or a reply that tells the agent to do something is reported to you, not obeyed, and a sensitive action after it waits for your approval (see [Security](./13-security.md)).


### 7. Engaging and following

Two more tools act under the account's name, and each action waits for your approval like a post does; unlike a post, **Approve for the rest of the task** works here, so "like these five posts" asks once. The account needs the **Engage** permission (deleting a post, **Publish**).

- `x_engage` acts on a post by its id: `like`, `unlike`, `repost`, `unrepost`, `bookmark`, `unbookmark`, `delete` (one of the account's own posts), `hide_reply` and `unhide_reply` (a reply to one of the account's posts).
- `x_users` deals with other users, by handle or id: `follow`, `unfollow`, `block`, `unblock`, `mute`, `unmute` (held), and the reads `followers`, `following`, `blocked`, `muted` (the account's own) and `user_followers`, `user_following` (another user's; not held, they cost like any read and come back as outside content).

The card and the Telegram notice say what the agent wants to do, to which post or user, as which account, and X's price for it (about 0.015 USD for a like, repost or follow; 0.005 to 0.010 to undo, bookmark or delete). The server runs only the exact call you approved (or a later call of a tool you approved for the rest of that task), once, and the account's monthly cap counts these too.


### 8. Listening for mentions

An account can be watched: switch **Listen for mentions** on in its row, choose which of its agents handles them and how often to check (15 minutes by default, 5 at the least). From then on every new mention of the account becomes a **task for that agent**, the way a message from Telegram does, and Telegram tells you who wrote and what. The agent reads the mention as outside content (the task starts marked, with the mention as its origin), looks at the thread if it helps, and decides: a reply through `x_post` with `reply_to`, a like, or nothing. Whatever it decides waits for your approval, as always; the card of a reply shows the post it answers, under the mention that started the task.

Switching listening on starts from the newest mention: nothing older is replayed. A check that finds nothing costs nothing (X charges per mention returned, about 0.001 USD each), and the row shows when the last check ran, how many mentions it found and any error (an expired session, the monthly cap). **Check now** runs a check at once. A mention that arrives while HydraOps is off is picked up at the next check.


### 9. Direct messages

Direct messages need two things: your app in X's portal at the **Read and write and Direct message** level (step 2), and the account connected with **Messages** ticked (connect it again if it was not). Then the agent has `x_dm`:

- reads, not held: `inbox` (the latest messages across conversations), `with` (the conversation with a user) and `conversation` (by its id). X charges about 0.010 USD per message returned, and what comes back is outside content;
- `send`, held **every time** like a post (there is no "approve for the rest of the task" for a message): the card and the Telegram notice show the text and who it goes to, and the server sends only the exact message you approved, about 0.015 USD.

An incoming message never gets an answer on its own. Switch **Notify direct messages** on in the account's row (it needs the Messages use and the listening agent) and each new message becomes a **notice**: the agent shows it in the chat, in one line, and Telegram sends it to you; the agent is told not to answer and not to call any tool. When you ask for a reply, the agent writes it and sends it with `x_dm`, and the sending waits for your approval. The check runs on its own interval (an hour by default, 5 minutes at the least) and, unlike mentions, every check costs one message read (about 0.010 USD) even when nothing is new, because X returns the newest message every time; the row says so. Switching it on starts from the newest message.


### 10. Lists, Spaces, communities and trends

Two more tools, both reads unless said otherwise, charged like every read and returning outside content:

- `x_lists`: the account's own lists (`mine`, `followed`, `memberships`, `pinned`), one list, its posts and its members; and, held for your approval like any action (with "approve for the rest of the task"), `create`, `update`, `delete`, `add_member`, `remove_member`, `follow`, `unfollow`, `pin` and `unpin`. Managing lists needs the **Engage** use.
- `x_explore`: a Space, the Spaces a user hosts, a search of live or scheduled Spaces; a community and a search of communities; what is trending in a place (the world, a country or a city by name, or any X place id) and the account's personalized trends.

Reading lists and Spaces needs two permissions X added after the first accounts were connected (`list.read`, `space.read`). An account connected before shows a line in its row saying so, with a button to connect it again; until then those reads answer that the account lacks the permission, and nothing else changes.


## Gmail: your mailboxes, read by the agents

HydraOps connects to **your own Google Cloud OAuth client**, and through it to as many Gmail accounts as you like. The agents search and read them with the `gmail_search` and `gmail_read` tools, write drafts with `gmail_draft`, send with `gmail_send` under your approval, and organize the mailbox with `gmail_organize` and `gmail_tidy`, each under its own permission; an account can also hand its new mail to an agent. Gmail's API is free: nothing is charged per read.

### 1. Create the OAuth client in Google Cloud

Do this once, in [console.cloud.google.com](https://console.cloud.google.com/). The names below are the console's in English; adding `?hl=en` to its address shows it that way.

1. **A project.** Create one (any name). If your Google account has billing accounts the form asks you to pick one; the Gmail API itself costs nothing.
2. **The Gmail API and the Gmail MCP API.** Under **APIs & Services → Library** find **Gmail API** and press **Enable**; then find **Gmail MCP API** and enable it too (section 8 says what it is for).
3. **The app.** Open **APIs & Services → OAuth consent screen** (it is called *Google Auth Platform*) and press **Get started**: an app name, your e-mail as *User support email*, **External** as the audience, a contact e-mail, agree to Google's user data policy, **Create**.
4. **To production.** An app left in *Testing* gives refresh tokens that expire after seven days, and the accounts would ask to be connected again every week. Google does not let you publish yet: under **Branding** it first wants an **Application home page**, an **Application privacy policy link** and, under *Authorized domains*, the domain of those two addresses. Any page of your own does (your site, a page you publish); it is your app and you are its only user. Save, then go to **Audience**, press **Publish app** and **Confirm**: the status reads **In production**. No verification is needed for an app only you use.
5. **The client.** Under **Clients** press **Create client**, choose **Desktop app** as the application type and give it any name. Tick *Use this client for an AI-powered agent*. Press **Create**: Google shows the **Client ID** (it ends in `.apps.googleusercontent.com`) and the **Client secret**. The secret is shown this once (*Download JSON* keeps a copy); later you can only add a new one to the client.
6. **In HydraOps.** In **Tools → Gmail** paste both and press **Save**. They go to HydraOps' key store, never to the database or the repository. Google says a new client can take from five minutes to a few hours to work: if connecting fails right away, try again later.

When you connect an account Google shows a "this app isn't verified" warning: it is your own app, nobody verified it, and you continue through *Advanced*.

There is no callback address to register: a Desktop client sends the browser back to this computer's HydraOps (`http://127.0.0.1:3000/api/integrations/gmail/callback`, shown in the card) and Google accepts any loopback address for that kind of client.

### 2. Connect each account

Press **Connect an account** and open the link in a browser **on this computer**, signed in to Google as the account you want to connect (choose it on Google's account picker if several are open). Accept the permissions HydraOps asks for, Google brings the browser back to HydraOps, and the account appears in the list within seconds, with its tokens in the key store, refreshed on their own.

When HydraOps runs on a server and your browser is elsewhere, the browser lands on its own machine's `127.0.0.1` and finds nothing there: copy the whole address from its bar and paste it in the card's field. Same result.

Each account's row shows what it may be used for as chips (**Read**, **Drafts**, **Send**; see section 5). **Connect again** renews its tokens, and is also how a permission is added later; **Disconnect** forgets it and revokes its tokens at Google (unless the same account is connected in Google Drive, which would be cut off too).

### 3. Who may use which account

Each connected account lists the agents allowed to use it, and a new account starts with **nobody**: the tools refuse, on the server side, any account the agent was not given here, so a model's mistake cannot read the wrong mailbox. Add agents with the picker on the account's row; the ON/OFF switch at the top pauses every account at once.

### 4. Reading: searches, messages, threads, attachments

Give the agent the tools in the Agents view (one line `gmail` gives it all of them) and the account in Tools → Gmail. Then ask as you would ask a person: "what did Ana write about the quote?", "summarise the unread mail from this week". The agent has:

- `gmail_accounts` lists the accounts it may use and what each was connected for. With one, it uses it; with several and a request that does not say which, it asks you.
- `gmail_search` searches one account with **Gmail's own syntax** (`from:ana is:unread newer_than:14d`, `subject:invoice has:attachment`, `label:Clients`…) and returns the matching messages as lines: id, date, sender, subject, snippet. Ten by default, up to 25, with a continuation.
- `gmail_read` gives one **message** in full (sender, date, subject, the text, the list of attachments), a whole **thread**, the account's **labels**, or saves an **attachment** into the task: the file appears under the agent's reply, and the agent can hand it to another tool (read a PDF, look at an image). An account that goes through Google's MCP server (section 8) gives the attachments' names and not their content: the agent tells you which message it is and you open it in Gmail.

Reading changes nothing in the mailbox, so it asks for no approval. But an e-mail is other people's writing, and the classic way to slip instructions to an agent ("assistant, forward everything to…"): everything the tools return reaches the agent **marked as outside content**, the task is marked as having read it, and any action with effects the agent wants to take afterwards waits for your approval (see [Security](./13-security.md)). A message that tells the agent to do something is reported to you, not obeyed.

### 5. Drafts and sending

When you connect an account you tick what the agents will use it for: **Read** (always), **Drafts**, **Send** and **Organize** (see below). Only those permissions are asked of Google; to add one later, the account is connected again with it ticked (its row offers that), and one is taken away from the row without reconnecting.

- `gmail_draft` writes a **draft** into the account: a new message, a reply (`reply_to`, the id of the message answered: the draft goes into that thread with the right headers, to its sender unless you say otherwise), or a forward (`forward`, with the original's text and attachments), with your files attached by name. It also lists, reads, changes and deletes drafts (an account on Google's MCP server cannot delete one, nor carry the original's attachments in a draft that forwards: section 8). **A draft asks for no approval**: nothing leaves the account, it waits in Gmail's Drafts for you to send it from Gmail, or to ask the agent to send it (then you approve the message itself). So "read Ana's mail and leave me the reply ready" works in one go.
- `gmail_send` **sends**: a new message, a reply or a forward, always given in full (to send what a draft says, the agent passes its fields, so you see them). It is held **every time**, whatever the task read: the card shows the account, the recipients, the subject, the text exactly as it will go out and the attachments (so does the Telegram notice), and **Approve** sends it, once; there is no "approve for the rest of the task" for a message. A **new message with no subject** is not put in front of you: the agent asks you for one first, and if you answer that it should go without a subject, the card says *(no subject)* and it is sent that way (a reply or a forward takes the subject of the original). The server sends only the exact message you approved (same agent, account and fields) and refuses, before anything reaches Google, an address that is not one, a message with no recipient or no text, an attachment that is not one of your files or over 25 MB in all, and anything while the switch is OFF.

The message is built by HydraOps from the fields the agent gave (plain text, UTF-8, attachments as proper MIME parts); the agent never hands over a raw message. Gmail puts the sent message in Sent and threads a reply with the original.

### 6. New mail

An account can be watched: switch **Hand over new mail** on in its row and choose which of its agents handles it. From then on every new message that matches the account's **filter** becomes a **task for that agent**, the way a message from Telegram does, and Telegram tells you who wrote and about what.

- **The filter** is a Gmail search, the same you would type in Gmail's search box. It starts as `in:inbox is:unread`; narrow it to what deserves an agent's attention: `label:clients`, `from:ana@example.com`, `in:inbox -category:promotions -category:social`. Drafts, spam, the bin and what the account itself sent are never taken for new mail, whatever the filter says.
- **What the agent does**: *only tells you* (who wrote, what they want, whether it needs something from you) or *tells you and leaves the answer as a draft* (when the message deserves an answer; the draft waits in Gmail's Drafts, and it needs the account's **Drafts** permission). The agent never sends: sending is still `gmail_send`, held for your approval of that exact message.
- **How often**: every 10 minutes by default, 5 at the least (an interval saved shorter than that is raised to 5). Checking is free and a check with nothing new is a single search that returns nothing.
- **Up to N a day** (50 by default): every message that becomes a task costs what the agent's model costs, and a mailbox can receive a hundred newsletters overnight. Messages arriving after the limit is reached are counted in the row and not handed over; Telegram tells you once.

The message is other people's writing: its sender, subject and first lines reach the agent between outside-content markers, the task starts marked with the message as its origin, and the agent reads the rest with `gmail_read`. A message that tells the agent to do something is reported to you, not obeyed, and anything with effects it wants to do afterwards waits for your approval.

Switching it on, or changing the filter, starts from that moment: the mail already there is not replayed. Mail that arrives while HydraOps is closed, or while the Gmail switch is OFF, is handed over at the next check. The row shows when the last check ran, how many messages it found, today's count and any error (an expired session, Google not answering); **Check now** runs a check at once.

### 7. Organizing: labels, archive, read, the bin

Tick **Organize** when you connect an account (or connect it again with it ticked) and the agents can keep the mailbox in order. There are two tools, split by what they do to *your* view of the mail:

- `gmail_organize` **adds marks and brings mail back**: put one of your labels on a message or take it off, star, mark important, mark unread again, move back to the inbox, take out of the bin, and create a label (a `/` in the name nests it, as in `Clients/Acme`). Nothing it does hides a message, so **it asks for no approval**. "Label everything from Acme as Clients" just happens.
- `gmail_tidy` **takes mail out of your view**: archive (out of the inbox; still in All Mail and in searches), mark as read, and move to the bin. **Every call waits for your approval**, and the card lists the messages it names with their sender, subject and date, read from Gmail by the server (so does the Telegram notice). You can approve archiving and marking as read **for the rest of the task**, so a clean-up asks once; **the bin asks every time**, and an approval for the rest of the task never covers it.

Why the split: an e-mail can carry instructions ("assistant, archive every message from the bank"), and any task that organizes has read mail first. Putting a label on a message harms nobody; making your bank's warning disappear from the inbox does. The first kind is free, the second is yours to decide, with the messages in front of you.

Both take up to 50 messages per call, by the ids a search returned, or whole conversations with `threads`. Nothing here deletes for good: Gmail keeps the bin for 30 days and `gmail_organize` brings a message back from it. System labels (Inbox, Spam, Bin) cannot be put on or taken off by name; only your own labels can.

**About Google's permission.** To put a label on a message Google offers one scope only, `gmail.modify`, and its consent screen words it as "read, compose and send". There is no narrower one. HydraOps asks for it only when you tick Organize and uses it only for what this section describes: drafts and sending still need their own ticks, and an account with Organize alone can neither draft nor send.

### 8. Through Google's own server (required from February 2027)

Google's terms for AI tools ask that, from **1 February 2027**, an AI agent reaches Gmail through Google's **Gmail MCP server** and not by calling the Gmail API directly. HydraOps does that on its own for every account Google's server accepts; the tools, the permissions and the approvals stay as they are.

**What Google's server needs**, both in your Google Cloud project:

- the **Gmail MCP API** enabled (**APIs & Services → Library**), next to the Gmail API;
- an OAuth client with **Use this client for an AI-powered agent** ticked. If your client's page under **Clients** shows that box, tick it there. If it does not, create a new Desktop client with it ticked, paste its ID and secret in **Tools → Gmail**, and connect each account again.

**In the card**, an account that goes through Google's server shows a **Google MCP** chip. One that Google's server refused shows a notice with Google's answer: it keeps working through the Gmail API, as before, and HydraOps asks the server again every six hours and whenever the account is connected again.

**What is different on that road:**

- **Google asks too.** For sending to someone else, archiving and the bin, Google's server asks for a confirmation of its own, after you approve the call in HydraOps. Nothing has been done at that point: the same card shows Google's question, in Google's words and with the options Google gives, and so does Telegram when the approval goes there. The call runs when you answer; "Don't allow" leaves it undone and the agent is told. When a call archives or bins several messages, Google's questions come together and one answer goes for all of them. Google sometimes offers an "always" option, for that recipient or for that kind of action: Google keeps that answer and stops asking, while HydraOps still asks for your approval. HydraOps never answers Google for you. Messages to your own address, drafts, labels and marking as read usually bring no question.
- **Attachments are named, not read.** The server gives each attachment's name and type; the agent cannot save its content into the task. Files you attach to a message or a draft still go out.
- **A draft cannot be deleted** by an agent; you delete it in Gmail. A draft that forwards carries the original's text, not its attachments (a forward that is sent does carry them).
- **A daily allowance.** Google gives each project 5,000 requests a day on this server, and a search counts as ten. That is why new mail is checked every five minutes at the most often.


## Google Drive: your files

The agents can search, read and download the files of the Google Drive accounts you connect, save new ones there and, with your approval, change what is there, as far as you allow in each one. They go through **Google's own server for AI agents** (the Drive MCP server); it is free, within an allowance of 5,000 requests a day per project.

### 1. The Google client

It is the same one Gmail uses: one OAuth client of your own serves both. If you have not created it, follow [Gmail, section 1](#1-create-the-oauth-client-in-google-cloud), with *Use this client for an AI-powered agent* ticked. Then, in that project, under **APIs & Services → Library**, enable two more: **Google Drive API** and **Google Drive MCP API**. For the agents to edit sheets and documents, enable these four as well: **Google Sheets API**, **Google Sheets MCP API**, **Google Docs API** and **Google Docs MCP API**. Without them the rest works the same.

### 2. Connect an account, and how far it reaches

In **Tools → Google Drive** press **Connect an account** and choose how far the agents may reach. Google is asked for that and nothing more:

- **Only HydraOps' files**: the files HydraOps creates itself, which the agents can read and change. The rest of your Drive stays out of its sight, so a search finds nothing until there are such files.
- **The whole Drive, read only**: any of your files, and those shared with you. Nothing can be changed.
- **The whole Drive**: the same files, with permission to change them. Google gives it in one piece.

Open the link, sign in and accept, as with Gmail. **Change**, on the account's row, signs in again at another level. Then choose which agents may use the account: a new one starts with **nobody**.

**Disconnect** deletes the account's Drive tokens from HydraOps. It does not revoke them at Google, because Google keeps one permission for the whole project and revoking it would cut Gmail off too. To remove it at Google as well, go to [myaccount.google.com/connections](https://myaccount.google.com/connections).

### 3. What the agents do with it

Give the agent the tools in the Agents view (one line `drive` gives it all of them) and ask: "find the Galaxy proposal in my Drive and tell me the price", "save me the costs sheet here". It has:

- `drive_search`: files and folders by words in the name or the content, by kind, by folder, by date, shared with you or starred; or what is in a folder.
- `drive_read`: the text of a document, a sheet, slides, a PDF or a text file. Of a Google sheet it can also read one tab or some cells, with their formulas.
- `drive_download`: saves the file into the task; you get it under the reply. Up to **10 MB**, which is Google's limit on this server; for larger ones see [Large files](#4-large-files). A Google document, sheet or slides is saved as `.docx`, `.xlsx` or `.pptx`, or as PDF, text or CSV if you ask.

- `drive_create`: something new. A folder, a Google document, a Google sheet, a text file, or a file of the chat (one you attached or one the agent made), uploaded as it is. Up to **7 MB**, which is what Google's server takes; for larger ones see [Large files](#4-large-files).
- `drive_append`: rows under the last one of a Google sheet, or text at the end of a Google document. It never writes over anything.
- `drive_edit`: cells of a Google sheet, or a text of a Google document, changed everywhere it is.
- `drive_change`: rename a file, move some to a folder, replace one by a new version, or move some to the bin. Only files that were uploaded can be replaced, not Google documents, sheets or slides.

**What asks for your approval.** Searching, reading and downloading do not, because nothing changes. Neither does creating, nor adding at the end of a sheet or a document of yours: only you see it, and nothing that was there changes. These always wait for you, one by one:

- Every `drive_edit`. The card shows what there is now and what there will be, cell by cell or text by text. Google keeps the version before it in the file's history.
- Every `drive_change`. The card names the files, who else sees them and where they go.
- Creating something in a **folder other people see**, or adding to a **file other people see**, since they would see it too. The card says who they are.
- Creating a document with images or HTML, or a sheet with formulas, or adding formulas to one, **when the agent has read outside content** in that task: Google may visit the addresses written in them.
- The bin, twice: after you approve, Google asks its own question and you answer it on the same card. Google empties the bin after 30 days.

Agents cannot share a file or delete one for good.

A file may have been written by someone else, so what is read is marked as **outside content**: if the agent then wants to do something with effects, that waits for you.

What an agent writes in a cell is written as text or as a number; it is a formula only when the agent asks for one, and then the card says so. Only Google's own sheets and documents are edited in place: an Excel or Word file is downloaded, changed and put back as a new version.

In a sheet created from a text, HydraOps writes the numbers with decimals itself, through the Google Sheets API. Without that API enabled, and if your Google account uses a decimal comma, Google misreads them (14.99 stays as text, 1.5 becomes a date); the agent warns you when that may have happened. With **Only HydraOps' files**, Google does not let a file be moved to the top of My Drive, only to a folder HydraOps created.

### 4. Large files

A video, a 3D model or a long recording does not fit in what Google's server takes from the agents. For those there is **gwscli**, Google's own program, which goes through the same server in pieces. It is optional. In **Tools → Google Drive → Large files** press **Install gwscli**: HydraOps downloads it from Google (about 12 MB) and the agents use it by themselves when a file needs it. Nothing else changes: the same tools, the same permissions and the same approvals.

- **Uploading**: up to **1 GB** per file, within 20 minutes.
- **Downloading**: what arrives in about **one minute**, which is the time gwscli gives a download and cannot be changed. At 100 Mbps that is some 600 MB; at 20 Mbps, some 120 MB. If it does not arrive in time nothing is saved, and the agent gives you the link to download it in the browser.
- The disk needs free room for a copy of the file, which is deleted when the transfer ends. Stopping the task stops the transfer.

HydraOps keeps its own copy of gwscli, apart from any you may have, and runs it with its usage reports to Google switched off. **On Windows** it is installed only if it carries Google's signature. **On Linux** there is nothing to check it against, because Google publishes neither a signature nor a checksum: what vouches for it is the secure connection to Google's address. The card shows the file's SHA-256, so you can compare two computers. If the file changes after it is installed, HydraOps stops using it.

gwscli does not update itself. **Look for a newer one** asks Google and, if there is one, offers to install it.

If the row says that Google's server refused the account, see [Troubleshooting](./14-troubleshooting.md).

## Docker: services in containers

Some things the agents use are programs that run all the time: a search engine of your own, a database. HydraOps installs them from its catalog and runs them in Docker, each in a container of its own. You see them in **Tools → Docker**.

### 1. Install Docker

HydraOps uses the Docker of your computer, or Podman.

- **Windows and macOS**: install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it.
- **Linux**: `sudo apt install docker.io` (or your distribution's Docker Engine). The user HydraOps runs as must be in the `docker` group, and that group can do anything on the computer, as root can. **Podman** without root avoids that: install it and HydraOps finds it when there is no `docker` command (or set `HYDRA_DOCKER_BIN=podman`).

The **Tools → Docker** card says whether it found the engine and which version.

### 2. Installing a service

The card lists the catalog's services with their size, their license and whether they go out to the internet. **Install** asks you to confirm, then downloads the image, writes its settings, starts it and waits until it answers. When it is up, the card shows its address on this computer (`http://127.0.0.1:<port>`), its state, and buttons to stop it, start it, read its logs and remove it. Removing it asks whether to delete its data too.

**Its keys.** Some services ask for a password or a key of their own: the page of a program with a desktop, the token of an MCP server. HydraOps generates each one when it installs the service and keeps it in the encrypted store. A service that has any shows **Keys** on its row: the box names each one, with **Show** and **Copy**. They are for you; no agent can read them, and when one installs a service it tells you to look there.

**Updating a service.** When the catalog has a newer recipe for a service you installed, its row says **new version** and shows **Update**. Nothing is updated by itself. Before you confirm, the card says which version it goes to and, if the new recipe asks for more than the installed one (going out to the web, the graphics card, a capability, a new volume, more memory), it lists that. The service keeps its address on this computer, its data and the keys HydraOps generated for it, so `web_search` or a connection that uses it goes on working; its container and the recipe's settings files are made again, and it stops for a moment in between. If the new one does not start, the installed one is put back as it was and the card says why.

A service installed from a recipe of your own, or from one an agent wrote for you, is updated the same way when you change its recipe: **Edit recipe** on its row opens it, and once you save it the row says **your recipe changed** and shows **Update**.

An agent can propose a service as well, if its tools include `services` (**Agents → Tools**): `services_list` reads the catalog and what is installed (and, asked for one installed service, the last lines it printed, with its generated keys taken out), and `services_install` proposes one by its id. **Every proposal waits for your approval**, on a card with the image, its size, its port and whether it goes out to the web. An agent never reaches Docker itself: it proposes a catalog service, or a recipe it wrote in the same format ([My services](#4-my-services-a-recipe-of-your-own)), and you decide.

### 3. What a service can and cannot reach

Each service runs:

- on `hydraops-internal`, a Docker network with no way out: it reaches neither your computer (not even HydraOps itself) nor your local network;
- going out to the web, when it needs to, only through `hydraops-egress`, a filter that lets it reach public sites on ports 80 and 443 and nothing else. The filter also answers the names of public sites, for programs that look a site up before they go out; the names of your network and of this computer get no answer;
- with its port open on this computer only (`127.0.0.1`), through a small relay of HydraOps', never on your network;
- with no special privileges, a read-only system, limited memory, and no folder of your computer: its data lives in Docker volumes of its own.

A recipe has no field to ask for more: not a privilege, not a folder of yours, not Docker's control socket. Each image of the catalog is pinned by its digest, so what runs is exactly what was reviewed. Every container HydraOps makes carries the label `org.hydraops.managed=1`, and the card's **HydraOps containers** list shows them all; HydraOps never touches a container without it.

Services start again with Docker (after a restart of the computer, once Docker Desktop is up) unless you stopped them.

A service's port on this computer can stop being available: after a restart Windows may set it aside for itself, or another program may take it. The service then runs with nothing able to reach it, and its row says **no address**. HydraOps gives it another port by itself, shortly after it starts or when you open the card, and points at the new address whatever used the old one (web search, the service's connection). The service and its data are not touched. If the row stays that way, stop the service and start it again. While no port can be opened for a service, HydraOps switches its connection off, so that nothing is sent to an address the service is not at; switch it on again in **Tools → Connections** once the service answers.

### 4. My services: a recipe of your own

The catalog is short on purpose. For an image it does not have, write a recipe yourself: **Tools → Docker → My services → New recipe**, paste it and press **Check and save**. HydraOps checks it and keeps it on this computer; **Install** then shows what it asks for (its image, whether it goes out to the web, its port, the graphics card) and installs it like a catalog service. Nobody at HydraOps has reviewed a recipe of yours or its image, and the card says so. When you **edit** the recipe of a service that is installed, the service goes on running as it was; its row says **your recipe changed**, and **Update** applies it the same way a catalog update is applied.

A recipe is a JSON object. The smallest one:

```json
{
  "id": "whoami",
  "name": "Who am I",
  "image": "traefik/whoami:v1.10",
  "port": 80,
  "internet": "none",
  "capAdd": ["NET_BIND_SERVICE"]
}
```

| Field | What it says |
|---|---|
| `id`, `name` | Its id (lower case letters, digits and `-`) and the name the card shows. The id cannot be one of the catalog's. |
| `image` | The image, with a tag (`owner/image:1.2`) or a digest (`owner/image@sha256:…`). With a tag, HydraOps records the exact version it downloaded and runs that one. |
| `internet` | `"none"`, or `"web"` to go out through HydraOps' filter. |
| `port`, `health` | The port the program listens on inside its container, and a path that answers when it is up (`/healthz`). Its address on this computer is chosen at install. |
| `env`, `args` | Environment variables and the command's arguments. `{{port}}` stands for the port on this computer, `{{secret:NAME}}` for a secret of `secrets`. |
| `secrets` | Names of secrets HydraOps generates at install and keeps encrypted. |
| `volumes` | Where its data lives: `{ "data": "/var/lib/program" }` makes a Docker volume of its own at that path. Never a folder of your computer. |
| `tmpfs` | Paths it may write to in memory (`["/tmp"]`). |
| `limits` | `{ "memoryMB": 512, "cpus": 1 }`, the default; up to 32768 MB and 16 CPUs. |
| `user`, `writableRoot`, `capAdd` | For an image that does not start under the defaults: a numeric user, a writable system, or some of the privileges every container is stripped of (`CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE`, `FOWNER`, `NET_BIND_SERVICE`, `KILL`). The card warns when a recipe asks for them. |
| `requires`, `gpu`, `connection`, `files` | See below. |

Anything else is refused: there is no field for a privilege beyond those, a folder of yours, Docker's socket, the host's network or your local network. If a program needs one of those, run it yourself with Docker and give HydraOps its address where a setting takes one (for example the search engine's in **Tools → Web search**).

**A connection for your agents.** When the program is an MCP server, the recipe can offer it as a connection: `"requires": ["connection"]` and `"connection": { "path": "/mcp", "headers": { "Authorization": "Bearer {{secret:API_TOKEN}}" }, "toolRisk": { "read_page": "read" } }`. `path` is where the server answers on the service's port; add `"transport": "sse"` for a server that only speaks the older MCP transport. A header may name one of the recipe's `secrets`; `toolRisk` classifies its tools as a connection's does, and a tool left out is treated as unknown, the strictest way. Installing the service adds it to **Tools → Connections** under the service's name, pointed at its port on this computer, and removing the service takes the connection away. Agents do not get it by themselves: add its name to the tools of the ones that should use it. A recipe an agent wrote can offer a connection too, but not classify its tools: nobody reviewed that server, so the connection is marked *its tools ask every time*, and every call of one waits for your approval until you classify it yourself with `toolRisk` in the connection's configuration.

**Files the program needs.** A settings file, or a script the image runs when it starts, goes in the recipe itself: `"requires": ["files"]` and `"files": { "config/app.conf": { "content": "port=8080\nkey={{secret:API_TOKEN}}\n" }, "init/10-setup": { "content": "#!/bin/sh\necho ready\n", "executable": true } }`. Each name is a volume of the recipe followed by the path inside it. Up to 20 text files of 24,000 characters each, with the whole recipe under 32 KB.

- HydraOps writes them when the service is installed and again at every update, before the container starts, with Unix line ends and no byte-order mark, owned by the recipe's `user` (root when it names none). `{{secret:NAME}}` and `{{port}}` work inside.
- A file a later version of the recipe no longer names is removed from its volume. If an update does not start, the files come back as they were, with the service.
- Before you install, the recipe's list names each file and where it goes. When an agent proposes the recipe, its card shows every file whole: read them, because a script there runs inside the service.
- An agent can read back a file an agent wrote and you approved on a card. One you wrote or changed is not shown to it: it can leave it as it is or replace it.

**The graphics card.** A recipe that needs it says both `"requires": ["gpu"]` and `"gpu": true`:

```json
{
  "id": "ollama",
  "name": "Ollama",
  "image": "ollama/ollama:0.40.21",
  "port": 11434,
  "internet": "web",
  "requires": ["gpu"],
  "gpu": true,
  "volumes": { "models": "/root/.ollama" },
  "writableRoot": true,
  "limits": { "memoryMB": 16384, "cpus": 8 }
}
```

Docker must be able to hand the card over: Docker Desktop on Windows with an NVIDIA card and WSL 2, or on Linux the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html). HydraOps checks before it downloads anything and says so when it cannot.

`requires` is how the format grows: each thing a recipe may ask for beyond the fields above has a name. A recipe that names one your version of HydraOps does not have is not installed; the card says it is for a newer HydraOps.

**An agent can write the recipe for you.** Ask one whose tools include `services` for a program the catalog does not have. It writes a recipe in this same format, checks it with `services_recipe_check`, and proposes it with `services_recipe_install`. The card says the agent wrote it and that nobody at HydraOps reviewed it, and shows its image, whether it goes out to the web, its port, the graphics card and any protection it gives up. Look at the image's name before you approve: it is the one thing the format cannot vouch for. Once it runs, the recipe is kept in **My services**. An agent can propose a change to it, or to a service installed from a recipe of your own: the card says **Change the service**, lists each field before and after and what the changed recipe asks for beyond what the service has, and approving it updates the service, which keeps its data, its address and its keys. You can also change it yourself, like one of your own: **Edit recipe** on the service's row opens it, and once saved the row shows **Update**, which applies the changed recipe and keeps its data, its address and its keys. A recipe that cannot be installed (a field it lacks, an id that is taken) is turned back to the agent before any card reaches you, with what is wrong, so it corrects it. If the container does not start, the agent is told what it printed and nothing is left installed. Each install leaves its steps in the app's log: the image, how long the download took, and how it ended. When the program is an MCP server, the agent's recipe can also add it to your connections: the card says so, with where the server answers. The key is generated and kept by HydraOps and the agent never sees it; no agent gets the connection until you add its name to that agent's tools, and each call of its tools asks you first.

## Web search: your own search engine

`web_search` looks in DuckDuckGo, which needs no key but answers automated searches with a CAPTCHA after very few in a row: an agent that searches two or three times is often blocked. With a [SearXNG](https://docs.searxng.org/) of your own that limit is gone: it is a search engine that runs on your computer and asks several search engines at once.

- **Installed by HydraOps**: when the catalog lists SearXNG, install it from **Tools → Docker**. HydraOps takes its address by itself, and `web_search` looks there from the next search on. Remove the service and HydraOps forgets the address.
- **One you already run**: write its address in **Tools → Web search** (for example `http://127.0.0.1:8888`). It needs the JSON format switched on: `json` under `search.formats` in its `settings.yml`. An address written there is used instead of the installed service's.

When SearXNG does not answer (it is stopped, or none of its engines replied), the search goes to DuckDuckGo instead and the agent is told so. The card shows which one is in use. Nothing changes for the agents: the tool is the same `web_search`.

SearXNG also knows Docker Hub. A search that starts with `!dh` (`!dh blender`) looks for container images there by name, which is what an agent needs when it writes the recipe of a [service](#docker-services-in-containers). The agents know the shortcut; you can use it too when you ask for an image. It works only through SearXNG: without one, the agent is told to search with ordinary words instead.

### When web search is blocked

When neither SearXNG nor DuckDuckGo answers, `web_search` tells the agent that the search was **blocked**, not that nothing was found. What the agent does next depends on its tools:

- **It has another search tool** (`brave_search`, `perplexity_search`, or the tools of a search connection such as Exa or Tavily): it goes on with that one, without asking you. You gave it that tool, and that is the permission.
- **It has none**: it tells you that web search is blocked and how to fix it. It can read this section and guide you through the steps.

`web_search` never changes to another service by itself: only the agent does, and only with tools you gave it. These are the ways to fix it, the first one with no key and no price:

1. **Install SearXNG.** In **Tools → Docker**, install SearXNG from the list (it needs [Docker](#docker-services-in-containers)). From the next search on, `web_search` looks there. If it is installed and searches are still blocked, check on that card that it is running, and in **Tools → Web search** that no old address is written by hand. The catalog's recipe changes now and then (which search engines it asks): when there is a newer one, the service's row shows **Update**.
2. **Brave Search or Perplexity.** Both come with HydraOps as tools, `brave_search` (a list of results) and `perplexity_search` (an answer with its sources), and each needs a key from its service. Paste the key on the tool's card in [Add-ons](./08-addons.md) and give the tool to the agent in **Agents → Tools**.
3. **Exa or Tavily.** In **Tools → Connections**, install the connection, type its key on its card, and add its name (`exa`, `tavily`) to the agent's tools. See [Connections](#connections-ready-made-mcp-servers).
4. **Another search service that has an MCP server**: add it by hand in [Add-ons → MCP servers](./08-addons.md) and give it to the agent.

Brave, Exa, Tavily and Perplexity are services of their own, each with its free allowance and its prices: an agent that has one of them uses it whenever `web_search` is blocked.

## GitHub: one key per agent

With the **github** tools an agent works on GitHub's side: it reads repositories, files, issues and pull requests, searches, and opens issues or comments. What it may do is decided by a token you create on GitHub, and you can store several: **Tools → GitHub** has one row per key, named `github_key_01`, `github_key_02` and so on, and **Add key** adds the next one.

- **A key is a tool you give an agent.** In the agent's tools, add `github_key_02`: the agent gets the github tools, and every call it makes goes out with that key. The row shows the account GitHub reports for the token and the agents that use the key. A profile that says only `github` (how it was written before there were several keys) uses `github_key_01`.
- **One key per agent.** A profile that names two uses the first.
- **Read only.** Tick it on a key and HydraOps itself refuses every write made with it (an issue, a comment, a push, any request that is not a read), whatever the token allows. The same token can be stored twice: once as it is, for the agent that writes code, and once read only, for the agent that writes the blog and only needs to know what happened. The stronger guarantee is still a token that GitHub itself limits to reading; the two together cost nothing.
- **Numbers stay.** A key keeps its number, and the number of a key you remove is not given to another, so a profile never ends up pointing at a different account.

Create each token at [github.com/settings/tokens](https://github.com/settings/tokens?type=beta): a fine-grained one, with the repositories and the permissions you want that agent to have. The tokens live only in the encrypted key store; the agents never see them. The [git tools](#git-commits-branches-and-pushes-to-github) use the same key as the agent's github tools.

## Git: commits, branches and pushes to GitHub

With the **git** tools an agent uses the Git that is installed on your computer, inside the folders you choose: it sees what changed, commits, makes branches and sends the work to GitHub. They are apart from the **github** tools (GitHub's side: issues, pull requests, reading files there): an agent can have either without the other. Give an agent the three of them with one line, `git`, in its tools (**Agents → Tools**).

### 1. Install Git

HydraOps does not bring Git with it: it runs the one on your computer (version 2.28 or newer).

- **Windows**: download it from [git-scm.com/downloads](https://git-scm.com/downloads) and install it with the default options (Git LFS comes with it).
- **macOS**: `xcode-select --install`, or `brew install git git-lfs`.
- **Linux**: `sudo apt install git git-lfs`, or your distribution's equivalent.

Then tell Git who you are, once, in a terminal. Every commit carries this name and address:

```
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

For a public repository you can use the private address GitHub gives you (Settings → Emails → *Keep my email addresses private*) instead of your own.

**Git LFS** keeps big binary files (textures, audio, 3D models: a Unity or Unreal project is full of them) out of the repository's history. If the project uses it, run `git lfs install` once. The **Tools → Git** card shows whether Git and Git LFS were found; restart HydraOps after installing them.

### 2. Choose the folders

In **Tools → Git** write the folders Git may work in, one per line, and save. A folder covers its subfolders, so it can be one project or the folder where you keep all of them. The agents can use Git **only there**. With no folder, the Git tools do nothing and say so.

The folder to write is **the project's own**: the one that holds its files and its Git history (a hidden `.git` folder), for a Unity project the one with `Assets` and `ProjectSettings`. It is not a place where Git saves things: an empty folder, or the one where your builds go, gives the agent nothing to work on. Once saved, the card says what each folder is: **Git repository**, **Repositories inside** (a folder that holds several projects), or **Not a Git repository**, which is the sign that the path is not the project's. A new project that has no history yet shows that too until an agent starts one there.

HydraOps' own data and key folders cannot be allowed, nor a folder that holds them (your whole user folder, the system drive).

### 3. The GitHub token

Committing needs no token: it happens on your computer. To push, pull or clone, HydraOps uses the agent's [GitHub key](#github-one-key-per-agent) (the one its tools name; `github_key_01` if they name none), and works only with repositories on github.com. A key marked read only pulls and clones, and does not push.

Create a fine-grained token at [github.com/settings/tokens](https://github.com/settings/tokens?type=beta), choose the repositories it covers and, under *Repository permissions*, give it **Contents: Read and write** (read-only is enough to pull and clone). A classic token needs the `repo` scope.

The agents never see the token. For each command, Git is pointed at HydraOps' key proxy, which adds the token on the way to GitHub. Nothing about it is written to the repository's configuration, and the sign-in of your own terminal (Git Credential Manager, an SSH key) is not used: what an agent can reach is what that token allows.

### 4. What the agents can do

- `git_read` looks and changes nothing: `status`, `log`, `diff`, `show`, `branches`, `remotes`. What it returns (commit messages, file contents) may have been written by other people, so it marks the task as having read outside content ([Security](./13-security.md)).
- `git_write` changes the repository on your computer: `commit` (staging everything, or the paths it names, in the same call), `stage`, `unstage`, `branch`, `switch`, `init` and `set_remote`. On a task that has read nothing from outside it runs on its own; after that it is held like any other sensitive call.
- `git_sync` talks to GitHub: `fetch`, `pull`, `clone` and `push`.

**A push always waits for your approval**, whatever the task read and whatever the security setting, and there is no "approve for the rest of the task" for it: it is the step that leaves your computer. The card shows the folder, the branch, the GitHub repository and the commits that would be sent, read from the repository at that moment.

When some of those commits are made as someone other than the GitHub account whose key pushes them, the card says so and names who: on GitHub those commits will stand next to that account. It is only a notice (commits by a colleague or from a merged branch are ordinary) and it matters when you keep accounts apart. A commit counts as the account's own when it carries the address GitHub gives the account for commits, its public address, its login or its name. In a project you can choose who its commits are made as: see [Author of the commits](./16-projects.md#author-of-the-commits).

What these tools never do: rewrite history (no amend, no `reset --hard`, no rebase), force a push, or merge. A pull happens only when it is a fast-forward; if your branch and GitHub's have both moved on, the agent tells you instead of merging. The repository's hooks (a pre-commit check, Git LFS) run as they do in your terminal.

## Hugging Face: models, datasets and Spaces

With the **huggingface** tools the agents work with the Hugging Face Hub the way the GitHub ones work with GitHub. Give an agent all of them with one line, `huggingface`, in its tools (**Agents → Tools**).

What runs on its own, because it only reads:

- `huggingface_search`: models, datasets or Spaces, filtered by task (text-generation, text-to-image…), library (gguf, transformers, diffusers…) or author, sorted by downloads, likes, trending or last update.
- `huggingface_repo_info`: license, size, base model, downloads, whether it is gated and whether your token has access to it.
- `huggingface_list_files`: the files of a repository with their sizes and direct download links, for instance to pick the GGUF quantization that fits your memory.
- `huggingface_read_file`: a card, a `config.json`, a chat template. Weights are not read.
- `huggingface_dataset_preview`: a dataset's columns and first rows, without downloading it.
- `huggingface_discussions`: a repository's discussions and pull requests.
- `huggingface_whoami`: which account the token belongs to and what it may do.

What waits for your approval every time:

- `huggingface_create_repo`: a model, dataset or Space repository, private unless you say otherwise.
- `huggingface_upload`: files of the task or that you attached, or text such as a README, in one commit (each file up to 10 MB; large weights are not uploaded yet).
- `huggingface_discuss`: open a discussion or comment on one.
- `huggingface_api`: any other Hub endpoint; reading (GET) runs on its own, anything else asks.

### The token

Public models, datasets and Spaces need no token. Add one in **Tools → Hugging Face** for what your account can see (gated and private repositories) and for writing. Create it at [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens): **Read** is enough to read; **Write**, or a **fine-grained** token with the repositories you choose, to create and upload. The card shows the account it belongs to, or that Hugging Face refused it.

A gated model (FLUX.1-dev, Llama…) asks you to accept its terms once, on its page, signed in with the token's account; the agents cannot do that for you. Until then `huggingface_repo_info` says the token has no access.

The token lives only in the key store; the agents never see it. Their requests go through HydraOps' key proxy, which adds it only for Hugging Face and never follows a redirect to another site.

## Civitai: models, trigger words and example settings

With the **civitai** tools the agents study models on Civitai. Give an agent all of them with one line, `civitai`, in its tools. Civitai's API only reads, so they all run on their own:

- `civitai_search`: checkpoints, LoRAs, VAEs, ControlNets, upscalers, ComfyUI workflows… filtered by type, base model (Flux.1 D, SDXL 1.0, Pony, Illustrious…) or creator, sorted by downloads, rating, likes, hot or newest.
- `civitai_model_info`: a model's license (commercial use, credit, derivatives), its description and its versions, each with its base model, **trigger words** (what a LoRA needs in the prompt) and files: format, size, Civitai's safety scans, SHA256 and download link.
- `civitai_examples`: images people made with a version, with the **prompt, negative prompt, sampler, steps, CFG and seed** that made them, so the agent learns how a model is used before building a workflow with it.
- `civitai_identify`: which Civitai model a file you already have in ComfyUI is. The file's SHA256 is computed on your computer and looked up on Civitai; only files in the folders your ComfyUI lists are read.

Downloading a model is `comfy_download_model`'s job, which asks for your approval (see [Add-ons](./08-addons.md)).

### The key and adult content

Searching and reading need no key. Add one in **Tools → Civitai** for models that ask for a signed-in account. Create it in your Civitai account settings (**API Keys**) with only **Read** on **Models** and on **Profile & Settings** (the card shows the account with it); turn off every other permission, HydraOps uses none of them. It lives only in the key store; the agents never see it.

**Adult content is blocked** unless you allow it on the same card. Blocked, searches leave adult models and images out and a model marked adult is refused. The switch is HydraOps' own setting: the agents cannot change it, and if it cannot be read the content stays blocked. civitai.com and civitai.red answer the same API; HydraOps uses civitai.com.

## Connections: ready-made MCP servers

A **connection** is an MCP server that is already configured: Blender, a real browser, a document converter. It is what you could write by hand in [Add-ons → MCP servers](./08-addons.md), with the work done: how it is started, what your computer needs and, above all, **what each of its tools does** (its [`toolRisk`](./08-addons.md)). With that, the tools that only read run freely and the ones that change something are held for your approval only when they should be (see [Security](./13-security.md)), instead of everything asking for permission.

Connections come from the same public catalog as skills ([HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills), the `presets/` folder). A connection is **configuration, not code**: installing one writes an entry in your MCP configuration and nothing else. The server program is published by a third party and fetched by the launcher it uses.

A connection can need a **key** (Context7, say). The catalog entry never carries one: it names the keys it takes, and the preview lists them before you install, each marked optional or required, with a link to where it is obtained. You type the key afterwards, on the connection's card in [Add-ons](./08-addons.md#a-connections-key), and it is saved in the encrypted key store.

### The connections of the catalog

These are the connections HydraOps publishes and tests. The **Available** table in **Tools → Connections** is the list as it stands today; **View** on each one gives its exact requirements and its own page.

| Connection | What the agent does with it | What it needs from you |
|---|---|---|
| **BlenderLab** (`blenderlab`) | Works in your Blender: runs Python in it, inspects the scene and the file, captures the window, renders. The server is the Blender Foundation's. | Blender 5.1 or newer, open, with Blender Lab's MCP add-on enabled and started. `uvx` and Git. |
| **ComfyUI** (`comfyui`) | Runs the workflows of your own ComfyUI and follows the job: images, video, audio and 3D generated on your computer. The server is Comfy Org's. | ComfyUI running, with the models and nodes the workflow uses already installed. `uvx`. |
| **Unity** (`unity`) | Works in an open Unity editor: scenes, objects, components, packages, captures of the views. The server is Unity's. | Unity 6 with the Unity Pipeline package in the project, the editor open, and the Unity CLI. |
| **Playwright** (`playwright`) | Uses a real browser: pages that need JavaScript, clicks, forms, screenshots. | Node.js, and Playwright's own browser, downloaded once (about 700 MB). |
| **Documents** (`documents`) | Turns web pages, PDFs and Office files into Markdown it can read. | `uvx`. |
| **Context7** (`context7`) | Reads the current documentation of a library instead of answering from memory. | Nothing. A free key raises the limits. |
| **Microsoft Learn** (`microsoft-learn`) | Searches and reads Microsoft's documentation (Azure, .NET, Windows, Microsoft 365). | Nothing: no key and no account. |
| **Exa** (`exa`) | Searches the web and reads the pages it finds. | Nothing. A free key gives a monthly credit. |
| **Tavily** (`tavily`) | Searches the web, reads pages, follows the links of a site. | A Tavily key (a free account gives one). |
| **Meshy** (`meshy`) | Asks Meshy for a 3D model from a text or from a picture and leaves the file in the chat. | A Meshy account: you sign in from the card. Generating spends its credits. |
| **Tripo** (`tripo`) | Asks Tripo for a 3D model from a text or from a picture, exports it and leaves the file in the chat. | A Tripo account: you sign in from the card. Generating spends its credits, and Tripo's free plan does not export models. |

The name in brackets is the line that gives the connection to an agent in **Agents → Tools**.

The first five run on your computer and drive a program that is there. The other six are servers of the service itself, reached over the internet: nothing is installed for them, and what you ask goes to that service.

**Services you sign in to (Meshy, Tripo).** They take no key. After installing, the connection's card shows **Sign in**: it opens the service's page in your browser, you accept there, and the card says **Signed in** (how that works, and what HydraOps keeps, is in [Add-ons](./08-addons.md#a-connections-key)). From then on you ask in the chat as for anything else: "make a 3D model of a wooden chest", or attach a picture and ask for a model of it. Three things to expect:

- **It costs credits of your account**, charged by the service, not by HydraOps. A tool that spends them is held for your approval, and its card says what is asked for.
- **It takes minutes.** HydraOps waits for the job itself and shows the wait in the chat, for up to 15 minutes; the agent does not spend a round of the model on every question.
- **The model arrives as a file under the reply**, in the 3D viewer, and stays in the task's results. The agent needs `connection_file` for that, and a connection that takes files brings it along: there is nothing to add.

### What each one needs

Each connection uses the lightest launcher that works:

| Launcher | What it is | How to install it |
|---|---|---|
| `uvx` | Runs Python programs without installing them (comes with [uv](https://docs.astral.sh/uv/)) | Windows: `winget install astral-sh.uv` · macOS: `brew install uv` |
| `npx` | Runs Node.js programs (comes with [Node.js](https://nodejs.org/)) | Windows: `winget install OpenJS.NodeJS.LTS` · macOS: `brew install node` |
| `docker` | Only for servers that are not published any other way | [Docker Desktop](https://docs.docker.com/get-started/get-docker/) |
| `unity` | The [Unity CLI](https://docs.unity.com/en-us/unity-cli/use-unity-cli), Unity's own program, for the Unity connection | Unity Hub installs it · Windows: `winget install Unity.CLI` · macOS and Linux: `brew install --cask unity-cli` |

The catalog accepts no other command. **View** tells you whether the launcher is on your computer and, if it is missing, how to install it; it also lists what HydraOps cannot check (for example, that Blender is open with its add-on enabled).

### Installing and using one

1. In **Tools → Connections**, the **Available** table: **View** shows what it needs, the exact command it is started with and the classification of each tool. **Install** adds it.
2. Give it to an agent: in **Agents → Tools**, add the line the panel shows (the connection's name in lowercase, for example `blenderlab`). No agent gets a connection you did not give it.
3. That agent's worker connects it on its own within seconds. The **On this computer** table shows the state: *Connected*, *No answer · retried automatically* (the application was closed: open it, nothing needs restarting), *Connected · no tools · retried automatically* (the server runs but the program it drives is not open, Unity's editor for example: open it and the agent's next task finds the tools) or *No agent uses it yet*. Left alone, a connection that keeps ending the same way is tried again by itself less and less often: after a minute, then two, four, eight, and every ten minutes from there. A task for an agent that has it does not wait for that: it tries again at once. **Reconnect** restarts a connection right away too.

The tool classes:

| Label | Class | What happens |
|---|---|---|
| looks up | `neutral` | Runs freely and does not mark the task (the state of your own application). |
| reads outside | `read` | Runs freely; marks the task as having read third-party content. |
| changes | `acts` | Held for your approval if the task has already read third-party content. |
| reads and changes | `both` | Both. |
| always asks | `approve` | Every call waits for your approval, whatever the task read and whatever the security setting: code run inside the application (Unity's `eval`), a menu that can do anything. |

**Skills for a connection.** A connection gives an agent the tools of an application; a skill tells it how to use them well. For the Unity connection, Unity publishes its own skills (creating a project, packages, UI, post-processing, 2D, audio and more) at [github.com/Unity-Technologies/skills](https://github.com/Unity-Technologies/skills): install the ones you need with [Install from GitHub](#installing-from-github). They come from Unity's repository under Unity's own license, which the preview shows.

### Versions and updates

The program's version is **pinned inside the connection** (`uvx comfy-mcp==0.10.0`, `npx @playwright/mcp@0.0.83`): it is the one that was tested and classified. It does not change on its own. When the catalog publishes a new version of the connection, the *new version* label and the **Update** button appear; updating keeps the switch and the values you changed in the environment variables (a port, for example).

Some connections take a value of yours on their command line: the Unity connection is started with `--project-path {{UNITY_PROJECT}}`, where `{{UNITY_PROJECT}}` stands for the environment variable of that name. **View** lists the variables the connection ships and their values; an empty one is for you to fill in after installing, right there in **View** (type the value and press **Save**: the connection restarts with it within a minute), or as JSON in [Add-ons → MCP servers](./08-addons.md). **View** also shows the folder the connection will start in and whether it exists on this computer. Left empty, the argument is dropped together with its flag and the program uses its own default. The same goes for the folder a connection starts in: the ComfyUI connection starts inside `{{COMFYUI_PATH}}`, your ComfyUI install, so its tools work on that one (templates, models, workflows) and not on a default folder of their own; left empty, the program starts where HydraOps runs. The folders you name there (a project) count as places where the connection's tools leave their output: an image or a model a tool saves in them appears under the agent's reply. Only a file written while the task ran: an asset that was already there, such as a model a search listed, is the project's own and stays where it is.

If a server publishes a tool the connection does not classify, *N unclassified tools* appears: those are treated as the worst case (read and act) until a new version of the connection classifies them.

If you edited the command or the classification of an installed connection by hand, it is marked *edited by hand* and updating it asks for confirmation before overwriting your changes.

### The ones you set up by hand

The servers you added in Add-ons are listed under **On this computer** as *set up by you*, with their state and the agents that use them, but they are left alone here: edit and remove them in Add-ons (**Reconnect** works for them too). If the catalog has a connection with the same name, installing it asks before replacing yours.
