import { readFile } from "node:fs/promises";
import path from "node:path";
import { agentsDir, githubKeyOfProfile, githubKeyTool } from "@hydraops/config";

// Which of the user's GitHub keys an agent uses (see github-keys.ts in @hydraops/config).
//
// The user gives an agent a key by naming it in the agent's tools profile (`github_key_02`).
// The worker reads the profile here; the model never names a key, so an agent can only ever
// reach the one it was given.

export const proxyBase = (): string => (process.env.KEY_PROXY_URL || "http://127.0.0.1:9099").trim().replace(/\/$/, "");

export const NO_AGENT = "This task carries no agent identity, so no GitHub key can be used.";

/** The number of the key `agentId` uses, or null when there is no agent to ask about. */
export async function githubKeyOfAgent(agentId: string | undefined): Promise<string | null> {
  if (!agentId || !/^[\w-]{1,80}$/.test(agentId)) return null;
  let lines: string[] = [];
  try {
    const md = await readFile(path.join(agentsDir, agentId, `${agentId}.tools.md`), "utf-8");
    lines = md.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("-")).map((l) => l.substring(1).trim());
  } catch { /* no profile: no key named */ }
  return githubKeyOfProfile(lines);
}

/** Whether a key holds a token and whether it only reads; null when the key-proxy does not answer. */
export async function githubKeyState(id: string): Promise<{ configured: boolean; readOnly: boolean } | null> {
  try {
    const r = await fetch(`${proxyBase()}/githubkeys`, { signal: AbortSignal.timeout(5000) });
    const d: any = await r.json();
    const k = Array.isArray(d?.keys) ? d.keys.find((x: any) => x?.id === id) : null;
    return { configured: k?.configured === true, readOnly: k?.readOnly === true };
  } catch { return null; }
}

export const noToken = (id: string) =>
  `No token is stored for ${githubKeyTool(id)}, the GitHub key this agent uses. The user adds it in HydraOps → Tools → GitHub.`;
export const readOnlyKey = (id: string) =>
  `${githubKeyTool(id)}, the GitHub key this agent uses, is read only in HydraOps: it reads and it does not write, so this was not sent. Tell the user; they decide it in Tools → GitHub.`;
