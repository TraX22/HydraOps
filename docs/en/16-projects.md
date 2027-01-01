# Projects

A **project** is a folder with your code and an agent that works on it. The agent reads the code, writes the change, and you see what it changed as a diff. Nothing reaches your folder until you accept it.

Each project has its own tab in the **Projects** section of the sidebar, with three parts: the project's files, the chat with its agent, and the changes waiting for you.

## What you need

- **Git** installed on your computer (version 2.28 or newer), with your name and e-mail set (or an author chosen for the project, see [Author of the commits](#author-of-the-commits)). The [Tools page](./09-tools.md#1-install-git) has the steps. Without Git the Projects view says so.
- An **agent**. Any agent works; in a project it gets the tools for the project's files on top of its own.
- **Write access to the project's folder.** On your own computer you have it. If HydraOps runs as a service on a server, the folder has to be listed in the service's unit first: see [Server mode](./12-server-mode.md#starting-on-boot-linux-systemd).


You do not need to allow the folder in Tools → Git, and you do not need a GitHub token: a project works on your computer only.

## Create a project

Press **New project** and fill in:

- **Name.** How the tab is called.
- **Folder.** The full path of the project's folder: a Git repository, or a folder that holds several (for example `backend` and `frontend`, each one a repository). HydraOps' own data and key folders cannot be a project.
- **Agent.** One agent per project.
- **Also load the agent's personal memory.** Off by default; see [Notes and memory](#notes-and-memory).

In the project's settings there is also **Announce this project's approvals on Telegram**, on by default. A project where the agent runs many commands sends one Telegram message per approval; switched off, what waits for you in this project waits in HydraOps only, and the rest of your Telegram notices stay as they are.

If the folder is not a Git repository yet, the tab offers to make it one:

- **With the files that are there**: every file goes into a first commit. What a `.gitignore` names stays out, so write one first if the folder has dependencies or secrets.
- **Empty**: the agent starts from an empty project and your files stay as they are, untracked.

Before you choose, the tab says how many files the first option would put in that commit. When they are thousands it says so and names the folders that hold most of them: that is almost always a sign that a `.gitignore` is missing.

When the folder has no `.gitignore` and HydraOps can tell what kind of project it is from a file only that kind has (Unity, Godot, Node.js, Python), it offers to **create a `.gitignore` for it first**, ticked by default. It leaves out what the tool makes again by itself: Unity's `Library`, `node_modules`, a Python virtual environment, and for Node.js and Python also the `.env` file. Nothing is deleted from the folder, and a `.gitignore` you already have is never touched. Untick it to commit the folder exactly as it is.

This matters most for a game-engine project: a Unity folder opened once in the editor holds tens of thousands of generated files, and a commit that takes them can only be undone by making the repository again.

## How the agent works

The agent **never writes in your folder**. For each repository of the project, HydraOps keeps a copy of its own on a branch called `hydraops/<project>`, made from the commit your branch is on. The agent reads and writes there.

This has three consequences worth knowing:

- **The agent sees what is committed.** Work you have not committed is not in its copy, and neither is anything Git ignores: dependencies, builds, `.env` files.
- **Its changes do not run in your folder.** Your development server keeps serving your version until you accept.
- **It can run the project's commands, one at a time and only when you approve each one.** Installs, tests, type checks and builds run on your computer, on the agent's copy: see [Commands](#commands).

Ask in the project's chat as you would in any chat: *"add a `slug` field to the notes and use it in the list"*. The agent does not ask permission for each file, because you decide on the whole change afterwards.

## Review, accept or discard

The **Changes** panel lists every file the agent changed, with the lines added and removed. Click a file to see its diff. The same files are marked in the tree: **A** added, **M** modified, **D** deleted.

- **Accept** saves the changes in your folder as **one commit on your branch**, under your name. The agent proposes the message, one line saying what the change does; edit it or write your own. Nothing is sent to GitHub: pushing stays with the [Git tools](./09-tools.md#git-commits-branches-and-pushes-to-github) and their approval.
- **Discard** drops the changes and puts the agent's copy back on your last commit. You can also discard one file.

Accepting never forces anything. It stops, and leaves the changes waiting, when:

- **Your branch changed the same lines in the meantime.** Discard the changes and ask the agent again; it starts from your latest version.
- **Your folder has unsaved work in the same files.** Commit or set aside your own changes, then accept again.
- **Git has no name and e-mail.** Set them once (see [Tools](./09-tools.md#1-install-git)).

If your branch moved on in *other* files, the agent's commit is simply placed on top of it.

The agent is told what you did. Accepting, discarding and editing a file by hand all happen outside the conversation, so at its next turn the agent gets a short note of them: which files became a commit, which changes you threw away, which files you edited. It will not go on as if a discarded change were still there.

While the agent is working, Accept and Discard wait until it finishes.

The repository's Git hooks (a lint on commit, for example) **do not run** on these commits. A repository can keep its hooks in a folder the agent can write, so running them would run what the agent wrote.

## Read and edit the code

Click a file in the tree and it opens in an editor, in a tab next to **Changes**. Several files can be open at once.

- **What you see is the agent's copy**: your last commit plus whatever is waiting to be accepted. The lines that differ from your commit carry a bar at the left.
- **You can edit.** Fix a detail yourself instead of asking for it. **Save** (or Ctrl+S) writes your edit to the agent's copy, where it joins the changes waiting for you; it reaches your folder when you accept, like the agent's work. Edits you have not saved are not part of what you accept, and the Changes panel reminds you.
- **While the agent is working the file is read-only.** When it finishes, an open file shows the new text by itself.
- **If the agent changed a file you were editing**, saving stops and says so, so that neither side's work is overwritten unseen. You choose: load the agent's version, or keep your text and copy what you need.
- **Closing a tab with unsaved edits asks first.** Going to another section and coming back keeps the open files and what you typed; reloading the page does not.

**Copy path** gives the file's place in your own folder, to open it in your usual editor. In the desktop app, **Show in folder** opens your file manager with the file selected; a file the agent created that you have not accepted yet is not in your folder, so it shows the closest folder that is. Remember that your folder has your version, not the pending changes.

The editor opens text files up to 1 MB. Images, builds and other binary files are not shown, and credentials files (`.env` and its variants, keys) are never opened. The templates a repository ships to show which variables exist (`.env.example`, `.env.sample`, `.env.template`) are ordinary files: you and the agent can read and write them, so keep real values out of them.

## Commands

The agent can run the project's commands: install the dependencies, run the tests and the type check, build, run a script or a generator. It reads what came out and goes on from there, so you no longer run each command yourself and paste the result back.

**Every command waits for you.** A card in the chat shows the exact command and the folder it would run in, with **Approve** and **Reject**. Nothing runs until you approve it, and each command is its own decision: there is no approving all the commands of a task at once.

Read the command before approving, and look at the pending change too: a command such as `npm test` runs the project's code as the agent has it now, including files it changed that you have not accepted yet. The card lists them. It also says when the command is likely to **download and install software from the internet**, and through what: by the command's own words (`npm install`, `pip install`, `cargo build`, `curl`…) or by what the project declares, as a `cmake` build does on a project with a vcpkg manifest. That notice names the package tools HydraOps knows; any command can use the network, so a command without the notice is not a promise that nothing is downloaded. When approvals are announced on Telegram, the message of a command carries the same: the command, its folder, what it is likely to download and how many unaccepted files it runs. It runs **on your computer, with your user and the tools you have installed**, and nothing isolates it from the rest of the machine: an approved command can do whatever you could do from a terminal. That is what makes any language and any tool work with nothing to prepare (if you can build the project in a terminal, so can the agent), and it is why the decision is yours every time.

- **Where it runs.** In the agent's copy of the project, with the changes it is working on, not in your folder. What a command writes stays in that copy: a file it generates is part of the pending change, and what Git ignores (`node_modules`, builds) stays there without showing in the diff. Your folder still gets only what you accept.
- **Which shell.** bash, on every system, so the agent writes one syntax. On Windows it is the bash that comes with Git; without it, PowerShell. Settings shows which one is used.
- **What it does not get.** HydraOps' own settings (its token, its addresses) are taken out of the command's environment. Your secrets files (`.env`, `.dev.vars`) are not in the agent's copy.
- **Git stays in the tab.** A command that would change something with Git (`git commit`, `git push`, `git reset`…) is refused before you are asked: you accept and commit from the tab. So is `git config`, even to read, because Git's settings can hold a token; the agent learns who the project's commits are made as from the project itself, so it has no reason to send you to set Git up. A command asked for while the project is not ready (its folder has no commits yet) is answered the same way, with no card. A generator that starts a repository of its own inside the project loses that repository's data; its files stay as files of your project.
- **Limits.** A command has 10 minutes unless the agent asks for more (up to 30) and is stopped, with everything it started, when the time is up. One command at a time per project.

What it does not do:

- **A program that keeps running**, such as a development server or a watcher: that is a [server](#servers), started apart.
- **Anything that asks a question.** Nobody can answer a prompt, so the agent passes every choice as an option of the command.

If you turn a command down, it does not run and the agent is told so; it should not ask for it again unless you say so.

## Servers

A development server, a watcher: a program that keeps running is not a command, which has to end. The agent starts it as a **server** of the project, and it stays up after the agent has answered, so you can open the page while you both keep working.

- **Starting one waits for you**, like a command: the card shows the exact command, the folder, the files the agent changed that you have not accepted, and which of your secrets files will be copied in. It runs on your computer, with your user and your tools, with nothing isolating it.
- **Where you see it.** Above the changes, the tab lists what is running, with the address the server printed (a link you can open), its last lines of output, and **Stop**. The agent can read that output and stop a server too; neither asks you anything.
- **It runs the agent's copy**, with its pending changes. Most development servers reload by themselves when a file changes, so you see the agent's work as it goes, before accepting it.
- **Several at once**, up to three per project, each with a name: an API and a web front, for instance.
- **When it ends.** When you or the agent stop it, when you delete the project, and when HydraOps closes. One left running by a HydraOps that ended abruptly is stopped the next time it starts.

### Your secrets files

A server runs the agent's copy, and your secrets files (`.env`, `.dev.vars` and their variants) are not in it, so a server that needs them would start without them. In the project's settings, under **Secrets files for the project's servers**, tick the ones a server needs. None is ticked to begin with.

- They are **copied into the agent's copy when a server starts and removed when the last one stops**. Between runs they are not there.
- Only a file that **Git ignores** in your repository can be copied: one it does not ignore would end up in the pending change.
- **The agent still cannot open them.** But the code the server runs, which the agent may have changed, can read them: that is what running its code with your secrets means. Use test keys where you can, and look at the pending change before approving a start.

## Instructions: HydraOps.md

`HydraOps.md`, at the top of the project's folder, holds the project's instructions: how it is built and run, its conventions, what not to touch. The agent gets it in every message of the project. Open it from the left column to write or edit it.

Because it goes whole into every message, the file holds **32 KB at most** (some 9,000 tokens). Under the box you see its size and roughly what it costs in each message, and a text over the limit is not saved: the page says by how much. Keep here what always applies, and put long reference material (a design document, a specification) in a file of the project that these instructions point to: the agent reads the part it needs.

The agent follows **only the text you accepted**:

- If the file came with the folder (a cloned repository, a colleague's copy) or changed outside HydraOps, the tab shows **to review** and the agent is not given it until you accept.
- If you ask the agent to write or update the instructions, its proposal waits for your approval in the chat, every time, with the full text in the card.

## The two files and your commits

`HydraOps.md` and `ProjectMemory.md` live in your folder but are **not part of your commits**. When the project's folder is a repository, HydraOps names them in the repository's own exclude list (`.git/info/exclude`), which stays on your computer: your `.gitignore` is not touched, and a `git add .` leaves them out.

- **To version them** (to share the instructions with a team, for example), open `.git/info/exclude`, delete the two lines with their names and leave the HydraOps line above them: that line tells HydraOps not to add them back.
- **If one is already in your repository's history**, ignoring it does not stop Git following it. The tab says so and gives the command: `git rm --cached <file>`, then a commit. The file stays in your folder.

## Notes and memory

`ProjectMemory.md`, also at the top of the folder, is where the agent keeps notes about the project: decisions and their reasons, how something is built, what was tried. It adds them on its own, and you can ask: *"note that the API runs on port 4000"*. Every message of the project carries these notes. You can read them from the left column and edit the file with any editor.

The notes reach the agent as notes, not as orders, and count as content from outside the app (see [Security](./13-security.md)): the file can come with a cloned folder.

By default the agent's **personal memory**, what it remembers from its own chat, is not loaded in a project, and "remember this" goes to the project's notes. Turn on **Also load the agent's personal memory** in the project's settings to have both.

## The project's chat is separate

A project's chat is not the agent's own chat. It has its own history, and what you talk about in one is not in the other. That keeps a project's long work out of your everyday conversations with the agent, and the other way round.

The slash commands work here too, including `/plan` (see [Commands](./15-commands.md)): in plan mode the agent only reads the project and proposes.

## A connection that follows the project

Some connections drive the project that is open in a program: the Unity connection works in the Unity editor. Such a connection is started for one folder, the one you wrote in its variable (`UNITY_PROJECT`), and there is only one of those. In a project's chat that is no longer your concern:

- If the project's folder is a project of that program (for Unity, a folder with `ProjectSettings/ProjectVersion.txt` in its root), the connection is started **for this folder** in this chat. The agent talks to the editor open on this project, whatever your variable says.
- Each project gets its own. Two projects with their two editors open work at the same time, each chat with its own editor.
- The agent needs the connection among its tools, as always (**Agents → Tools**). Nothing else is set up.
- If the editor is not open on this project, the agent has no tools of that connection in this chat: open it, and the next message finds them.
- After a while with no task of the project using it, the project's own connection is closed. The next task starts it again.

The project's settings (the gear next to the agent) list these connections under **Connections on this project**, with the folder they work on, and say so when the project's agent was not given one.

Outside a project's chat, and in a project whose folder is not of that kind, the connection works as you configured it.

> **What such a connection does is done at once, in your folder.** Everything else in a project waits for you: the agent writes in its own copy and you accept or discard. A connection like Unity's is different, because the editor is open on your real folder: an object the agent creates, a scene it changes or a package it adds is there the moment the tool runs, with no review. And the other way round: a script the agent writes with the project's tools stays in its copy, so the editor does not see it until you accept it. The tools that can do anything (running code in the editor) still wait for your approval, as they do everywhere.

## Settings and deleting

The gear next to the agent opens the project's settings: its name, its agent, the memory switch, whether its approvals are announced on Telegram and who its commits are made as. Under **Commands** it says how the agent's commands run on this computer and with which shell, and under **Secrets files for the project's servers** you choose which of your secrets files a server gets.

### Author of the commits

A new project whose agent has a GitHub key starts with that key's account as its author, so that its commits are made as the account that pushes them. Otherwise, and when the folder's repository already names an author of its own, the commits are made as whoever your computer's Git says: the name and e-mail you set when you installed it. **Author of the commits** shows the choice and lets you change it. There are three choices:

- **The Git of this computer**: nothing is set for the project.
- **The account of the agent's GitHub key**: the key the project's agent works with, the one its tools list names (see [GitHub: one key per agent](./09-tools.md#github-one-key-per-agent)). Your other keys are not offered: the agent cannot push with them. The name is the account's, and the address is the one GitHub gives that account for commits (it ends in `users.noreply.github.com`): GitHub links the commits to the account and no address of yours is shown.
- **A name and an e-mail address** that you type.

The author is written in the settings of the project's own repository (every repository of the project, when it has several). So it holds for the commits made when you accept changes, for the agent's own commits, and for the ones you make yourself in a terminal in that folder. Your computer's Git settings are not touched. Going back to **The Git of this computer** takes it out of the repository again. Deleting the project does not: the repository is yours and keeps the author you chose.

Under the choice, the panel shows who a commit made now would be made as, as Git itself answers. If you give the project another agent, or the agent another key, the author stays as it was and the panel says that it comes from a key the agent no longer works with: saving the settings moves it to the account of the agent's key, unless you pick another choice.

Commits that already exist keep their author: HydraOps does not rewrite history. If a project has commits you do not want under an account, fix that before you publish it.

**Delete the project** removes the agent's copies and their branch. Your folder, its files, the two project files and the chat's history stay. If changes are still waiting, deleting warns you that they will be lost.

If another program has files of the copy open (an editor or a game engine working on it), the copy cannot be removed at that moment. HydraOps says so, with the folder, and removes it the next time it starts; you can also close that program and delete the folder yourself. The project itself is gone either way.

## Security, in short

- The agent's tools reach only the project's copies: no other folder, nothing of Git's own data, no credentials file, no link that leads elsewhere.
- Code the agent wrote runs only as a command or a server you approved, shown to you exactly as it will run. It runs on your computer with no isolation: the approval is the protection, so read it. HydraOps runs nothing of the agent's on its own.
- Reading code counts as reading outside content: after it, anything the agent wants to send or do outside the project waits for your approval, as on any task (see [Security](./13-security.md)).
- A push always waits for your approval.
