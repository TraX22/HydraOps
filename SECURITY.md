# Security policy

**English** | [Español](SECURITY_es.md)

## How to report a vulnerability

Write to **security@hydraops.org**, or use GitHub's **private vulnerability reporting**:
*Security* tab → *Report a vulnerability*. Both channels stay private until a fix exists.

Please don't open a public issue for a security bug.

## What to expect

This is a single-maintainer project: a response may take days. Credit will be given to
reporters, unless they prefer otherwise.

## Current posture — read before reporting

These are not vulnerabilities; they are known, documented design decisions. A report
about them adds nothing new:

- **Connections from the machine itself pay no toll.** The API listens out of the box
  **on loopback only** (`127.0.0.1`), and opening it to the network is an explicit
  decision — `HYDRA_HOST=0.0.0.0` — that requires defining `HYDRA_AUTH_TOKEN` (without a
  token, the API stays on loopback). Loopback traffic is accepted without a token on
  purpose: a local process can already read the entire disk, so asking it for a token
  adds no security — and if a reverse proxy sits in front, there is
  `HYDRA_AUTH_STRICT=1`. The token travels in the clear over HTTP: it is meant for the
  local network; for access from the internet, put HTTPS or a VPN in front.
- **Agents execute tools.** That is what they do. The guard
  (`packages/addons/src/guard.ts`) blocks credential paths, catastrophic commands and
  requests to internal networks, and redacts secrets from results, but it is **not a
  sandbox**: real isolation requires containers, and it is on the roadmap. The same goes
  for a project's commands (`project_run`): each one waits for the user's approval, and
  once approved it runs on the user's computer with the user's rights.
- **An add-on's code runs with the same rights as HydraOps.** What you write in
  `my_addons/` loads as it is. An add-on from the catalog, from a GitHub repository or
  written by an agent (`create_addon`) is installed only after you see every file of it,
  and it comes in switched off; once you switch it on, its code is trusted like your own.
- **A key store without a keyring or a passphrase is weak.** The keys are encrypted, and
  the master key lives in the system's keyring or comes from `HYDRA_KEYSTORE_PASSPHRASE`.
  A Linux server with neither keeps it in a `master.key` file next to the stores, readable
  by its user only. HydraOps reports that case as weak; set a passphrase to avoid it.

What we very much do want to hear about:

- API keys leaking past the key-proxy, or a key reaching an address other than the one it
  was typed for (a connection's or an add-on service's);
- ways to bypass the guard, path escapes when reading or writing files, SSRF in
  `fetch_url`;
- an action that changes something running without the user's approval after the task
  read outside content, or a held action being approved by anything but the user;
- an add-on, a skill or a connection installed with content other than the one the user
  was shown;
- and any path by which a prompt ends up executing something the user didn't ask for.

## Where the keys live

Real keys exist **only** in the encrypted key store, outside the project and the data
folder: `%APPDATA%\hydraops\` on Windows, `~/.config/hydraops/` on Linux and
`~/Library/Application Support/hydraops/` on macOS. It holds the API keys, the sessions of
the accounts you connect (ChatGPT, X, Gmail) and the keys of connections and add-on
services, each file encrypted with AES-256-GCM.

Neither the repository, nor the database, nor the `.env`, nor the backups, nor the worker
processes ever see them: wherever a key should appear there is a placeholder (`proxy`, or
`{{secret:NAME}}` in a connection or an add-on), and the key-proxy puts the key in at the
network boundary, only on the way to the address it belongs to.

If you find a real key anywhere else, **that is a bug** and deserves a report.
