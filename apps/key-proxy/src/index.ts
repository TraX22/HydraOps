/**
 * key-proxy — HydraOps credential firewall.
 *
 * The only process that knows the real API keys. Workers talk to cloud LLM
 * providers through http://127.0.0.1:9099/<provider>/... using the literal
 * placeholder key "proxy"; this proxy swaps in the real key at the network
 * boundary and forwards the request unchanged (streaming included).
 *
 * Real keys live in the key store — outside the project tree on purpose, so
 * agent file tools scoped to the repo can never read them. Its per-platform
 * location is resolved once in @hydraops/config (keyStoreFile).
 * The file is managed by the API (Config view) and re-read here on change.
 */
import http from "node:http";
import { stat } from "node:fs/promises";
import { KeystoreError, githubKeyOf, githubKeysState, keyStoreDir, keyStoreFile, readStore, securePrivateDir } from "@hydraops/config";
import { handleControl as chatgptControl, isConnected as chatgptConnected, proxy as chatgptProxy } from "./chatgpt.js";
import { handleControl as xControl, hasAccounts as xHasAccounts } from "./x.js";
import { handleControl as gmailControl, hasAccounts as gmailHasAccounts } from "./gmail.js";
import { clearLeftovers as clearGwscliLeftovers } from "./gwscli.js";
import { handleControl as driveControl, hasAccounts as driveHasAccounts } from "./drive.js";
import { proxyGit } from "./github-git.js";
import { handLocalSecrets, loadRegistry, proxyConnection, startProxyToken } from "./connections.js";
import { handleSignInControl } from "./connection-signin.js";
import { proxyAddonService } from "./addon-services.js";
import { callerGone, fetchForCaller, relayBody } from "./upstream.js";

const PORT = Number(process.env.KEY_PROXY_PORT || 9099);
const KEYS_PATH = keyStoreFile;
// A model request with a few images is some MB; nothing legitimate comes near this.
const MAX_BODY_BYTES = 64 * 1024 * 1024;

type AuthStyle = "bearer" | "x-api-key" | "google" | "x-subscription-token";
// optional: the service answers without a key too (public reads), so a missing key is not an
// error; the request goes out unauthenticated and the answer carries x-hydra-no-key: 1.
// noRedirect: a redirect is handed back instead of followed, so the key never reaches the
// host it points to (Hugging Face sends file downloads to its CDN with a signed link).
const PROVIDERS: Record<string, { host: string; keyName: string; auth: AuthStyle; optional?: boolean; noRedirect?: boolean }> = {
  openai:     { host: "https://api.openai.com",                    keyName: "OPENAI_API_KEY",     auth: "bearer" },
  groq:       { host: "https://api.groq.com",                      keyName: "GROQ_API_KEY",       auth: "bearer" },
  xai:        { host: "https://api.x.ai",                          keyName: "XAI_API_KEY",        auth: "bearer" },
  openrouter: { host: "https://openrouter.ai",                     keyName: "OPENROUTER_API_KEY", auth: "bearer" },
  mistral:    { host: "https://api.mistral.ai",                    keyName: "MISTRAL_API_KEY",    auth: "bearer" },
  anthropic:  { host: "https://api.anthropic.com",                 keyName: "ANTHROPIC_API_KEY",  auth: "x-api-key" },
  google:     { host: "https://generativelanguage.googleapis.com", keyName: "GEMINI_API_KEY",     auth: "google" },
  leonardo:   { host: "https://cloud.leonardo.ai",                 keyName: "LEONARDO_API_KEY",   auth: "bearer" },
  deepseek:   { host: "https://api.deepseek.com",                  keyName: "DEEPSEEK_API_KEY",   auth: "bearer" },
  qwen:       { host: "https://dashscope-intl.aliyuncs.com",       keyName: "QWEN_API_KEY",       auth: "bearer" },
  kimi:       { host: "https://api.moonshot.ai",                   keyName: "KIMI_API_KEY",       auth: "bearer" },
  glm:        { host: "https://api.z.ai",                          keyName: "GLM_API_KEY",        auth: "bearer" },
  minimax:    { host: "https://api.minimax.io",                    keyName: "MINIMAX_API_KEY",    auth: "bearer" },
  // Brave Search API — brave_search tool. Auth via X-Subscription-Token header.
  brave:      { host: "https://api.search.brave.com",              keyName: "BRAVE_API_KEY",      auth: "x-subscription-token" },
  // Perplexity Sonar API — perplexity_search tool.
  perplexity: { host: "https://api.perplexity.ai",                 keyName: "PERPLEXITY_API_KEY", auth: "bearer" },
  // GitHub REST API — github tools. Bearer works for classic and fine-grained PATs. The user
  // may have several keys (see github-keys.ts in @hydraops/config): /githubkey/<number>/…
  // picks one, and /github/… is the first, as when there was only one.
  github:     { host: (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/$/, ""), keyName: "GITHUB_TOKEN", auth: "bearer" },
  // Hugging Face Hub and its dataset viewer — huggingface tools. The token is optional.
  huggingface: { host: "https://huggingface.co",                   keyName: "HF_TOKEN",           auth: "bearer", optional: true, noRedirect: true },
  hfdatasets: { host: "https://datasets-server.huggingface.co",    keyName: "HF_TOKEN",           auth: "bearer", optional: true, noRedirect: true },
  // Civitai — civitai tools (civitai.red answers the same API; only civitai.com is used). The key is optional.
  civitai:    { host: "https://civitai.com",                       keyName: "CIVITAI_API_KEY",    auth: "bearer", optional: true, noRedirect: true },
};

// Hop-by-hop / auth headers that must never be forwarded as-is
const STRIP_REQUEST_HEADERS = new Set([
  "host", "connection", "content-length", "transfer-encoding", "keep-alive",
  "accept-encoding", "authorization", "x-api-key", "x-goog-api-key", "x-subscription-token", "proxy-authorization",
]);
// fetch() auto-decompresses, so these response headers would lie to the client
const STRIP_RESPONSE_HEADERS = new Set([
  "content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive",
]);

let keysCache: { mtimeMs: number; keys: Record<string, string> } = { mtimeMs: -1, keys: {} };
let keystoreComplaint = "";
async function loadKeys(): Promise<Record<string, string>> {
  try {
    const st = await stat(KEYS_PATH);
    if (st.mtimeMs !== keysCache.mtimeMs) {
      keysCache = { mtimeMs: st.mtimeMs, keys: (await readStore<Record<string, string>>(KEYS_PATH)) ?? {} };
      keystoreComplaint = "";
    }
  } catch (e) {
    if (e instanceof KeystoreError) {
      // Undecryptable is not "no keys": keep what we had and say so once.
      if (keystoreComplaint !== e.message) { keystoreComplaint = e.message; console.error(`[key-proxy] ${e.message}`); }
      return keysCache.keys;
    }
    keysCache = { mtimeMs: -1, keys: {} };
  }
  return keysCache.keys;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = req.url || "/";
    if (url === "/health") {
      const keys = await loadKeys();
      // Report only WHICH providers have a key, never the values
      const configured = Object.entries(PROVIDERS)
        .filter(([, p]) => (keys[p.keyName] || "").trim())
        .map(([name]) => name);
      // "github" is any of the user's GitHub keys, not only the first.
      if (!configured.includes("github") && githubKeysState(keys).some((k) => k.configured)) configured.push("github");
      // "chatgpt" is the user's ChatGPT plan (Sign in with ChatGPT), not a key.
      if (await chatgptConnected()) configured.push("chatgpt");
      // "x" is the user's X accounts (their own X app), not a key.
      if (await xHasAccounts()) configured.push("x");
      // "gmail" is the user's Gmail accounts (their own Google OAuth client), not a key.
      if (await gmailHasAccounts()) configured.push("gmail");
      if (await driveHasAccounts()) configured.push("drive");
      return sendJson(res, 200, { ok: true, configured });
    }

    // The user's Google Drive accounts: each one's sign-in, tokens and reading (drive.ts).
    const drive = url.match(/^\/drive(\/.*)?$/);
    if (drive) {
      if (await driveControl(req, res, (drive[1] || "/").replace(/\?.*$/, ""))) return;
      return sendJson(res, 404, { error: "Unknown drive path" });
    }
    // The user's Gmail accounts: the OAuth client's credentials and each account's sign-in and tokens (gmail.ts).
    const gmail = url.match(/^\/gmail(\/.*)?$/);
    if (gmail) {
      if (await gmailControl(req, res, (gmail[1] || "/").replace(/\?.*$/, ""))) return;
      return sendJson(res, 404, { error: "Unknown gmail path" });
    }

    // The user's X accounts: the app's credentials and each account's sign-in and tokens (x.ts).
    const x = url.match(/^\/x(\/.*)?$/);
    if (x) {
      if (await xControl(req, res, (x[1] || "/").replace(/\?.*$/, ""))) return;
      return sendJson(res, 404, { error: "Unknown x path" });
    }

    // The ChatGPT plan: its own sign-in and token handling (chatgpt.ts), the same
    // /<provider>/<path> shape for the model calls.
    const chatgpt = url.match(/^\/chatgpt(\/.*)?$/);
    if (chatgpt) {
      const rest = chatgpt[1] || "/";
      // Awaited, so a request dropped because the caller left ends in the catch below.
      if (rest.startsWith("/v1/")) return await chatgptProxy(req, res, rest);
      if (await chatgptControl(req, res, rest.replace(/\?.*$/, ""))) return;
      return sendJson(res, 404, { error: "Unknown chatgpt path" });
    }

    // Which GitHub keys hold a token and which only read: never the tokens.
    if (url === "/githubkeys") return sendJson(res, 200, { keys: githubKeysState(await loadKeys()) });

    // Git's own traffic to GitHub (the git tools): the same key as the github tools, sent
    // the way Git over HTTPS takes it (github-git.ts). /githubgitkey/<number>/… picks the key.
    const git = url.match(/^\/githubgit(?:key\/(\d{2}))?(\/.*)?$/);
    if (git) {
      const key = githubKeyOf(await loadKeys(), git[1] ?? "01");
      return await proxyGit(req, res, git[2] || "/", key.token, key.readOnly);
    }

    // Signing in to a connection with an account: start, status, the pasted address, sign out (connection-signin.ts).
    if (url.startsWith("/connection-signin/")) return await handleSignInControl(req, res, url.slice("/connection-signin/".length), await loadRegistry());
    // A connection (an MCP server over HTTP) that has a key or a sign-in: to its own address, with it (connections.ts).
    if (url.startsWith("/connection/")) return await proxyConnection(req, res, url.slice("/connection/".length), await loadKeys());
    // A program HydraOps starts on this computer: its key, to whoever shows this run's token (connections.ts).
    if (url.startsWith("/connection-secrets/")) return await handLocalSecrets(req, res, url.slice("/connection-secrets/".length), await loadKeys());

    // A service an add-on's code calls: to its own address, with its key (addon-services.ts).
    if (url.startsWith("/addon/")) return await proxyAddonService(req, res, url.slice("/addon/".length), await loadKeys());

    const githubKey = url.match(/^\/githubkey\/(\d{2})(\/.*)?$/);
    const match = githubKey ? ["", "github", githubKey[2]] : url.match(/^\/([a-z]+)(\/.*)?$/);
    const provider = match ? PROVIDERS[match[1]] : undefined;
    if (!match || !provider) return sendJson(res, 404, { error: "Unknown provider prefix" });

    const keys = await loadKeys();
    // GitHub: the key the address names. One the user marked read only takes no request
    // that could change anything, whatever its token allows.
    const github = provider === PROVIDERS.github ? githubKeyOf(keys, githubKey?.[1] ?? "01") : null;
    if (github?.readOnly && !["GET", "HEAD"].includes(req.method || "")) {
      res.writeHead(403, { "content-type": "application/json", "x-hydra-read-only": "1" });
      return void res.end(JSON.stringify({ error: "This GitHub key is read only in HydraOps." }));
    }
    const realKey = github ? github.token : (keys[provider.keyName] || "").trim();
    if (!realKey && !provider.optional) {
      return sendJson(res, 401, { error: `No API key stored for '${match[1]}'. Add it in HydraOps Config.` });
    }

    let targetPath = match[2] || "/";
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string" && !STRIP_REQUEST_HEADERS.has(name.toLowerCase())) {
        headers[name] = value;
      }
    }
    if (!realKey) {
      // An optional key that is not stored: the request goes out as is.
    } else if (provider.auth === "bearer") {
      headers["authorization"] = `Bearer ${realKey}`;
    } else if (provider.auth === "x-api-key") {
      headers["x-api-key"] = realKey;
    } else if (provider.auth === "x-subscription-token") {
      headers["x-subscription-token"] = realKey;
    } else {
      // google: header auth + replace any placeholder ?key= param
      headers["x-goog-api-key"] = realKey;
      targetPath = targetPath.replace(/([?&])key=[^&]*/, `$1key=${encodeURIComponent(realKey)}`);
    }

    const init: RequestInit = { method: req.method, headers, ...(provider.noRedirect ? { redirect: "manual" as const } : {}) };
    if (req.method && !["GET", "HEAD"].includes(req.method)) {
      // The body is read whole before it goes out. Streamed, an answer the service sends
      // before it has read the whole request (a 401, a 400 for an image too large, a 429 or
      // a 529 "overloaded") makes fetch() throw "fetch failed", and the caller gets a 502
      // with no reason instead of the status it should act on.
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > MAX_BODY_BYTES) return sendJson(res, 413, { error: `Request body over ${MAX_BODY_BYTES / 1024 / 1024} MB` });
        chunks.push(c as Buffer);
      }
      init.body = Buffer.concat(chunks);
    }

    const upstream = await fetchForCaller(res, provider.host + targetPath, init);

    const outHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!STRIP_RESPONSE_HEADERS.has(name.toLowerCase())) outHeaders[name] = value;
    });
    if (!realKey) outHeaders["x-hydra-no-key"] = "1";
    res.writeHead(upstream.status, outHeaders);
    relayBody(res, upstream);
  } catch (err: any) {
    // The caller hung up and its request to the service was dropped with it: not a failure.
    if (callerGone(res)) return;
    const cause = err?.cause?.code || err?.cause?.message;
    console.error("[key-proxy] %s %s failed:", req.method, req.url, (err?.message || String(err)) + (cause ? ` (${cause})` : ""));
    if (!res.headersSent) sendJson(res, 502, { error: "Upstream request failed" });
    else res.end();
  }
});

// Loopback only: never reachable from the network
// Installations from before 0.1.82 left the store folder and keys.json with the system
// defaults (world-readable on Linux); tighten them once at start.
securePrivateDir(keyStoreDir).then((failed) => {
  if (failed.length) console.warn(`[key-proxy] could not restrict permissions of: ${failed.join(", ")}`);
}).catch(() => {});

// The token asked of whoever wants the key of a program HydraOps starts: new on every start.
startProxyToken().catch(() => {});

server.listen(PORT, "127.0.0.1", () => {
  clearGwscliLeftovers();
  console.log(`[key-proxy] listening on http://127.0.0.1:${PORT} — keys file: ${KEYS_PATH}`);
});
