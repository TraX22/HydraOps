# Troubleshooting

## I send messages and nobody answers

- **Are there agents?** Without agents, tasks silently stay unassigned. Create one in the Agents view.
- **Does the agent have a usable model?** If its model belongs to a provider with no key, the task fails. Check its profile and the Settings view.
- **Are the workers alive?** System view: if the worker matching the agent's type is down, its logs say why.
- **Is `nats-server` installed?** It is the bus that connects the API to the agents; without it the workers won't start and tasks go unanswered. Install it (double-click `.deb`/`.rpm` on Linux) per [Installation](./02-installation.md) and check with `nats-server --version`.

## "No local server configured" / connection errors with the local model

The three `LOCAL_LLM_*` variables live in the `.env` — see [API keys & models](./04-api-keys.md). Check that `LOCAL_LLM_URL` points to your actual server (with `/v1` if applicable) and that the server is running. No need to restart HydraOps: it is re-read on every task.

## The agent doesn't "see" the images I attach

The agent's model must have vision. With a local model, the server must also have the multimodal projector loaded (in llama.cpp, the `mmproj` file); if the model is text-only, the agent will invent a description instead of seeing the image.

## "The model did not answer in time"

Each **answer** of the model may take up to **10 minutes** with cloud models and **15** with the local model. The clock runs per round: it starts when a round is sent to the model, pauses while that round's tools run (a Blender build or a page read has its own limit, set on the connection) and restarts on the next round. So a long task of many rounds is never cut for being long; what is cut is a provider that stops answering. When it happens, the task is closed with what the finished rounds spent and the chat explains it. **Config → Longest model answer** changes the minutes (1 to 25). As a last resort a whole run is also capped at 25 minutes (`HYDRA_LLM_TIMEOUT_MIN` in the `.env` lowers it), below the 30-minute sweep of stuck tasks.

## "The model got stuck repeating the same text"

A model can fall into a loop: it writes the same sentence or the same block again and again, in its answer or in its reasoning, and never ends. It happens mostly with small local models and long instructions, and the same task can work one day and loop the next. HydraOps reads what the local model writes as it writes it (LM Studio, llama.cpp and other servers that speak the same protocol) and stops the call as soon as the end of the text is one block repeated many times, instead of leaving the computer busy until the time limit above. The chat says so and the task is closed; nothing is tried again by itself, because a model that looped on a task usually loops on it again.

Send the task again and, if it loops again, give that agent another model. The cut looks for a block that repeats exactly: a model that goes round in circles with different words each time is still stopped only by the time limit. Cloud models are not watched this way. `HYDRA_LLM_REPEAT_CUT=0` in the `.env` turns the cut off.

## The agent says it did something, and nothing changed

Some models, the small local ones above all, write that they are using a tool ("*(running `project_write` on main.c)*", "done, the file is fixed") without calling it. Nothing was read and nothing was written; the next answer then builds on work that never happened. When an answer names a tool the agent has and the task made no call to it, the chat says so under the answer: *"The answer names project_write, but the agent did not call that tool in this reply. If it says it used it, that did not happen."* The same line follows the answer in Telegram, and the agent's next request is told, so it does not carry on as if the work were done.

The warning looks only at tool names, so it has two limits. An answer that claims work without naming a tool ("I fixed it") gets none. And an answer that names a tool for another reason (to say it was *not* used, or to list what it can do) gets the warning too, which is why it is worded as a condition. A name you wrote in your own message never triggers it. If an agent does this often, give it a model that calls tools reliably: it is the model's habit, not a setting.

## It won't start: NATS not found

The `nats-server` binary must be on the `PATH`, in a `nats/` folder inside the repository, or pointed to with `NATS_SERVER_BIN` in the `.env` — see [Installation](./02-installation.md). The Windows installer ships it inside; this only applies to running from source.

## It won't start: port 3000 is taken

Something else listens on 3000 (another HydraOps instance?). Close the other application or change `PORT` in the `.env`.

## I can't reach the application from another device

- Are `HYDRA_HOST=0.0.0.0` **and** `HYDRA_AUTH_TOKEN` in the `.env`? Without a token, the API stays on `127.0.0.1` on purpose.
- Does the machine's firewall allow port 3000?
- After too many failed login attempts there is a temporary per-IP block: wait a few minutes.

## I lost the token

It is in plain text in the server's `.env` (`HYDRA_AUTH_TOKEN`). Change it whenever you want and restart the stack; open sessions keep working until they expire or log out.

## The Windows installer fails when updating

Close HydraOps before installing: the installer cannot overwrite files in use.

## The Update button says files of the application were changed

This happens in an installation from source. The update puts the new version's files over the clone, so it stops when a file the application ships was changed there, and names the files. Save your change somewhere else or discard it (`git checkout -- <file>`), then press **Update** again.

Files of your own that Git does not track (an add-on in `my_addons/`, a note, a script) do not stop the update from 0.1.111 on. Before that version any of them did, with the notice "there are local changes in the repository". To leave an older version, tell Git to ignore the folder and press **Update** again:

```bash
cd ~/HydraOps
echo "/my_addons/*/" >> .git/info/exclude     # your add-ons (0.1.110 and earlier)
echo "/projects/" >> .git/info/exclude        # your projects (0.1.102 to 0.1.105)
```

Nothing of yours is touched. If the notice stays, `git status` shows which other file is in the way.

Updating to 0.1.111 takes the example add-on `get_current_time` out of `my_addons/`: the examples moved to `examples/my_addons/`, so that the folder holds only what is yours. If an agent of yours used it, copy it back: `cp -r examples/my_addons/get_current_time my_addons/` and restart.

## A post I saved in the calendar asks for approval again when it is time to publish

That entry is a task with the text inside ("on Friday publish this"), not a scheduled post. You approved the task; at its time the agent writes the post again, and a post always waits for your approval. Entries saved before 0.1.107 are of that kind. Open the entry in the Calendar: a scheduled post shows its account and its text and names no task. To change one, remove it and ask the agent to schedule the post again: the card you approve then is the post with its date, and it goes out at its time without asking. See [Scheduled tasks](./10-scheduled-tasks.md#the-calendar).

## Something broke after an update

Before every update started from the sidebar, HydraOps makes a copy of your installation (agents, skills, users, settings, database). Open **System → Backups**, find the copy marked *before update* and press **Put back**: the app restarts on the data you had before. Your current state is kept as a copy too, so nothing is lost by trying. The copy belongs to the previous version, so the usual migrations bring it forward on start. See [Statistics & System](./11-stats-system.md#backups).

## After restarting the computer, my own search engine finds nothing

A service that goes out to the web (SearXNG, Crawl4AI) does it through HydraOps' filter, a container the engine starts by itself when the computer boots. If it starts before the network has its name servers, it is left with none: the services keep running and reach nothing, a search answers with no results, and `web_search` falls back on DuckDuckGo. From 0.1.129 HydraOps checks the filter shortly after it starts, and now and then after that, and restarts it when this is the case. On an older version, restart it yourself:

```bash
docker restart hydraops-egress
```

There is a second way to the same result. When the engine starts every container at boot, it can hand the filter's address to a service before the filter starts, and the filter then stays stopped: `docker ps -a` shows `hydraops-egress` as exited. The Docker card marks each service this leaves cut off as **no way out to the web**. From 0.1.131 HydraOps keeps that address out of the services' reach and starts the filter by itself. On an older version, stop in **Tools → Docker** the services that go out to the web, start the filter, and start the services again:

```bash
docker start hydraops-egress
```

## A connection (MCP server) does not connect

Open **Tools → Connections** and look at its state. *No agent uses it yet*: give it to an agent in Agents → Tools; a worker only starts the servers its agents were given. *No answer · retried automatically*: the application it drives is closed (open Blender, start the add-on's server) or the launcher is missing; **View** says whether `uvx`, `npx` or `docker` is installed and how to get it. Nothing needs restarting: it is retried on the next task. The first start of a server can take a minute or more, while it downloads itself.

## An agent on "Automatic" fails to generate images

Update to 0.1.46 or newer: the old default engine was a Google model that no longer exists. If it still fails, pick an engine by name in the agent's profile and check that provider's key in Config.

## I deleted a project and its folder is still on disk

A program had files of the agent's copy open when you deleted the project: an editor, a game engine, a development server of your own. HydraOps told you so with the folder's path and removes it the next time it starts. To free the space now, close that program and delete the folder (it is inside `projects/` in the data folder). Your own project folder is never touched by this.

## An agent's command in a project shows only part of its output

A command keeps the start and the end of what it printed and leaves out the middle when it is long, and says how much it left out. Ask the agent to send the output to a file and read the part it needs, or to filter it in the command itself. Before 0.1.105 a long command could leave almost none of its output for the agent: update.

## A Gmail account says it still calls the Gmail API directly

Google's server for AI agents refused that account, and the notice quotes its answer. Two things make it accept: the **Gmail MCP API** enabled in your Google Cloud project, and an OAuth client with **Use this client for an AI-powered agent** ticked (see [Gmail, section 8](./09-tools.md)). Then press **connect again** on the account's row. Until then the account works as it always did; Google's terms stop allowing that for AI agents on 1 February 2027.

## Google's Drive server refused an account

The account's row in **Tools → Google Drive** quotes Google's answer. Check three things in the Google Cloud project of your OAuth client: the **Google Drive API** is enabled, the **Google Drive MCP API** is enabled, and the client has **Use this client for an AI-powered agent** ticked. A change there can take a few minutes. Then press **Check again** on the row.

## Does reinstalling erase my data?

No. Data and keys live outside the installation (`%APPDATA%\HydraOps` and `%APPDATA%\hydraops\keys.json`). Uninstalling and reinstalling gives you back your agents, your history and your keys. That also means **deleting the application does not delete your keys**: for that, delete those two folders.

## Where to look when none of this fits

The logs: System view, or the files in `storage/logs/` inside the data folder (under systemd, `journalctl -u hydraops -f`). With the error snippet, open an issue in the repository or write to **hi@hydraops.org**. You can also follow the project and reach us on X: [@HydraOpsApp](https://x.com/HydraOpsApp).
