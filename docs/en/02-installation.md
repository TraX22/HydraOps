# Installation

## Option A — Windows installer

1. Download `HydraOps-x.y.z-setup.exe` from the repository's *Releases* page.
2. Run it and pick the installation folder. It needs no Node, no pnpm, nothing else: everything is inside.
3. Open HydraOps from the Start menu. It starts with no agents: you create the first one from the Agents view (see [First steps](./03-first-steps.md)).

Your data goes to `%APPDATA%\HydraOps` and your API keys to `%APPDATA%\hydraops\keys.json`, outside the installation folder: updating the application never deletes anything of yours.

The installed app checks for a new version on its own (at start and every six hours) and downloads it in the background: the sidebar shows the download under the version line and then offers **Restart and install**. Nothing is applied until you press it: HydraOps then makes a copy of your installation (kept in **System → Backups**, marked *before update*) and restarts to install. Closing the application does not install the downloaded version; the button is still there the next time you open it. Clicking the version line checks again right away.

### The system tray and starting with Windows

Closing the window with the **X does not stop HydraOps**: the window hides and an icon stays in the system tray, next to the clock, while the agents, scheduled tasks and the Telegram bot keep working. A click on the icon brings the window back; **Quit**, in its menu, really stops everything.

In **Config → Desktop** you can change that behaviour and turn on **Start with Windows** (and, if you like, **Start in the tray**, without opening the window): the PC boots and HydraOps is already running. That is what a dedicated 24/7 machine wants. Windows lists it under Settings → Apps → Startup, where it can be switched off too.

Every shutdown is written with its reason to `%APPDATA%\HydraOps\shell\logs\shell.log` (the X, Quit, sign-out…), in case it ever looks like it "disappeared".

## Option B — from source (Windows, Linux, macOS)

Requirements:

- **Node 20 or newer**
- **pnpm 9** (`corepack enable` activates it if you have Node)
- The **nats-server** binary — **required**: it is the message bus that connects the API to the agents; without it the *workers* won't start and tasks never get answered. Install it for your system (pick the latest version from the [nats-server releases](https://github.com/nats-io/nats-server/releases)):
  - **Debian / Ubuntu (and derivatives):** download the **`.deb`** for your architecture — `nats-server-vX.Y.Z-amd64.deb` for a 64-bit PC, `-arm64.deb` for ARM (Raspberry Pi, etc.). Install it by **double-clicking** it (opens the system's software installer) or from the terminal:

    ```bash
    sudo dpkg -i nats-server-*-amd64.deb
    # or, if you prefer apt (resolves dependencies) — note the ./ :
    sudo apt install ./nats-server-*-amd64.deb
    ```

    (A bare `apt install nats` does NOT work: `nats-server` is not in the apt repos.)

  - **Fedora / RHEL / openSUSE:** download the matching **`.rpm`** (`nats-server-vX.Y.Z-amd64.rpm`) and **double-click** it, or run `sudo rpm -i nats-server-*-amd64.rpm`.
  - **macOS:** `brew install nats-server`.
  - **Windows:** `choco install nats-server` (or just use the `.exe` installer from Option A, which already bundles it).
  - **Universal fallback (any OS):** download the compressed binary (`.tar.gz` / `.zip`) and put it on your `PATH`, in a `nats/` folder inside the repository, or point to it with `NATS_SERVER_BIN` in the `.env`.

  To check it installed correctly: `nats-server --version`.

```bash
git clone https://github.com/TraX22/HydraOps.git
cd HydraOps
pnpm install
cp .env.example .env
```

And to start (it builds the packages + interface for you, so after a `git pull` there's no separate build step to remember):

```bash
pnpm serve
```

That brings up the whole stack and leaves the application at `http://127.0.0.1:3000`. The command's output prints the exact URLs. To keep it running 24/7 or open it to your local network, continue in [Server mode](./12-server-mode.md).

On Windows you can also use the desktop window from source with `pnpm desktop`.

**Your data lives in the clone.** Running from source, the agents, the chats (the database), the skills, the uploads and the settings are kept in the repository folder itself (`agents/`, `db.sqlite3`, `skills/`, `storage/`, `.env`; git ignores them all). Updating is always `git pull`, as described below; never delete the folder and clone again to "reinstall", since that takes the data with it. Make a copy first from **System → Backups** if you need to touch the folder: copies are kept outside it (see [Statistics & System](./11-stats-system.md#backups)).

### Updating (Linux, macOS and Windows from source)

Two ways; both keep your data (agents, database, attachments and keys live outside the code).

**From the app.** When a new version is out, the sidebar shows **Update to x.y.z** above the version line, in every view (and a link to what the release brings). Pressing it makes HydraOps `git pull` the latest release, rebuild and restart its own services, with the step in progress shown in that same block; the interface reloads when it is done. If a step fails, the block says so and **System** keeps the full log. It only works when the installation is a git clone with no unsaved local changes (it tells you if there are). A copy of your data is made first, so if the new version gives you trouble you can put the previous state back from **System → Backups**.

**By hand**, from the repository folder:

```bash
git pull
pnpm install      # only needed when dependencies changed; harmless to run every time
pnpm serve        # builds packages and interface and starts; applies the database migrations before starting anything
```

If the stack was running, stop it first (Ctrl+C, or `systemctl stop hydraops` if you set it up as a service; see [Server mode](./12-server-mode.md)). To know which version you have: it shows at the bottom of the sidebar, and `git describe --tags` in the terminal.

**If `git pull` says the branches have diverged** ("You have divergent branches and need to specify how to reconcile them"): the repository's history was rewritten in September 2026, and an older clone no longer shares those commits with GitHub. It is not a code conflict. Align your copy with GitHub's:

```bash
git status                      # if it lists modified files you want to keep, save them elsewhere first
git fetch origin
git reset --hard origin/main
```

This only rewrites the versioned code: your database, `storage/`, `.env`, your agents and your profile live outside git and are not touched. Then carry on with `pnpm install` and `pnpm serve`.

## After installing

Continue with [First steps](./03-first-steps.md): set up an API key (or a local model) and create your first agent.
