import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { docsDir } from "@hydraops/config";
import { HydraTool, ToolContext } from "../../types.js";
import { proposedAddon } from "../../addon-proposal.js";

// create_addon — an agent proposes an add-on: tools written in code, and optionally the
// services they call, a connection and skills (granted separately: `create_addon` in
// tools.md).
//
// An add-on is code that runs on the user's computer, so nothing is written on the agent's
// say-so. Every proposal is held for the user's approval, whatever the task read and
// whatever the security mode. The card shows what the add-on is and every file, and on
// approval it is installed SWITCHED OFF, as one from the catalog is: approving puts it on
// the computer, switching it on is a second decision.
//
// Two calls are not proposals and are not held: `guide: true` alone, which returns the
// manual's page for add-on authors, and a proposal that could never be installed (a file
// an add-on may not bring, an import it cannot have), which is answered at once with what
// is wrong, so the user is never asked to approve something that would then fail.

const apiUrl = () => (process.env.HYDRA_API_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");
const GUIDE_PAGE = "17-developing-addons.md";
const isGuideRequest = (a: any) => !!a && a.guide === true && !String(a.name ?? "").trim() && !(Array.isArray(a.files) && a.files.length);

const HOW_TO_CALL = `
[HOW TO PROPOSE IT]
Call create_addon with:
- name: the add-on's folder, lower case with "-" or "_" (home-lights).
- title, description: what the user reads on its card.
- tools: each tool your code exports, with its class: { "lights_status": "read", "lights_on": "approve" }.
- files: the code, as { path, content }. "index.ts" exports the tools. Do NOT send addon.json: it is written from these fields.
- services, connection, skills: only when the add-on brings them, exactly as the manual page above shows them in addon.json. A skill named in "skills" needs its file "skills/<name>/SKILL.md" among the files.
- version: leave it out for a new add-on. To change an add-on YOU proposed before, send it whole again with a higher version (1.0.1).

Choose the class of each tool for what it does: a tool that changes or sends something the user would want to see first is "approve".
The user is shown every file before approving, and the add-on is installed switched off: tell them to switch it on in the Add-ons view and to give an agent its tools.`;

async function guideText(): Promise<string> {
  const dir = process.env.HYDRA_DOCS_DIR || docsDir;
  const page = await readFile(path.join(dir, "en", GUIDE_PAGE), "utf-8").catch(() => "");
  return page
    ? `[GUIDE FOR ADD-ON AUTHORS]\n${page.trim()}\n[END GUIDE]\n${HOW_TO_CALL}\n\nNothing was proposed. When the add-on is written, call create_addon again with its fields and files.`
    : `The manual's page for add-on authors is not installed with this copy of HydraOps.\n${HOW_TO_CALL}`;
}

async function createAddon(args: any, ctx?: ToolContext): Promise<string> {
  if (isGuideRequest(args)) return await guideText();
  const agentId = ctx?.agentId?.trim() || "";
  const proposal = proposedAddon(args, agentId);
  if ("error" in proposal) return `The add-on was not proposed: ${proposal.error} Nothing was shown to the user. Fix it and call create_addon again.`;
  // This runs only once the user approved the call on its card. The API is told WHICH
  // approval: it installs what that held call holds, and takes nothing from here.
  if (!ctx?.approvedActionId) return "The add-on was not installed: this call is not running under an approval of the user's. Propose it again.";
  let r: Response;
  try {
    r = await fetch(`${apiUrl()}/api/addons/proposed/install`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({ actionId: ctx.approvedActionId }),
    });
  } catch (e: any) {
    return `The add-on was not installed: HydraOps did not answer (${e?.message ?? e}).`;
  }
  const data: any = await r.json().catch(() => ({}));
  const name = proposal.manifest.name;
  if (r.ok && data?.success) {
    const tools = Object.keys(proposal.manifest.tools);
    return (
      `Add-on "${name}" ${data.updated ? "updated to" : "installed,"} version ${data.version}. It is switched OFF${data.updated ? " (every version an agent writes is, until the user switches it on)" : ""}. ` +
      `Tell the user: switch it on in the Add-ons view` +
      (tools.length ? `, and give an agent its tools in Agents → Tools (${tools.join(", ")})` : "") +
      `. You cannot use its tools in this task.`
    );
  }
  const why: Record<string, string> = {
    name_taken: `there is already an add-on in a folder named "${name}" that an agent did not write, and it is never replaced. Pick another name.`,
    not_newer: `"${name}" is already installed at that version or a newer one. To change it, send it again with a higher version.`,
    tool_taken: `a tool name is already taken on this computer (${(data?.tools ?? []).join(", ")}). Rename it.`,
    edited: `the user edited files of "${name}" since it was installed (${(data?.files ?? []).join(", ")}); it was not replaced. Ask them.`,
    incomplete: String(data?.detail ?? "it is not complete"),
    invalid: String(data?.detail ?? "it is not valid"),
    not_approved: "HydraOps has no approval of the user's for this proposal. Propose it again.",
  };
  return `The add-on was not installed: ${why[String(data?.error)] ?? `${data?.error ?? `HTTP ${r.status}`}${data?.detail ? ` (${data.detail})` : ""}`}`;
}

const fileSchema = z.object({
  path: z.string().describe('Relative path inside the add-on: "index.ts", "lib/client.ts", "skills/<name>/SKILL.md".'),
  content: z.string().describe("The file's whole content."),
});

export const createAddonTool: HydraTool = {
  name: "create_addon",
  title: "Create add-on",
  // The guide, and a proposal that cannot be an add-on (answered with what is wrong), are not
  // held; everything else always asks.
  // With nothing known of the call (a listing, plan mode) it reports the proposal: always asks.
  risk: (args: any) => {
    const named = !!args && (!!String(args.name ?? "").trim() || (Array.isArray(args.files) && args.files.length > 0));
    return isGuideRequest(args) || (named && "error" in proposedAddon(args)) ? {} : { sensitive: true, approval: "always" };
  },
  // The guide is a manual to follow: the model gets all of it, not a digest.
  vault: false,
  description:
    "Propose a NEW add-on for HydraOps: tools written in code that the agents can then call, and optionally the services they call with a key, a connection (MCP server) and skills. Use it when the user asks for a capability no tool gives and it is worth building. Call it first with only `guide: true` to read how add-ons are written. The user sees every file and approves or rejects; an approved add-on is installed switched off.",
  schema: z.object({
    guide: z.boolean().optional().describe("true, with nothing else: returns the manual for add-on authors and how to call this tool. Call this first; it proposes nothing and needs no approval."),
    name: z.string().optional().describe('The add-on\'s folder: lower case letters and digits with "-" or "_", e.g. home-lights.'),
    title: z.string().optional().describe("What the interface calls it (60 characters at most)."),
    description: z.string().optional().describe("One or two sentences: what it gives the agent."),
    version: z.string().optional().describe("Leave out for a new add-on (1.0.0). Higher than the installed one to change an add-on you proposed before."),
    tools: z.record(z.string(), z.enum(["neutral", "read", "acts", "both", "approve"])).optional().describe("Each tool the code exports, with what it does."),
    files: z.array(fileSchema).max(20).optional().describe("The add-on's files. index.ts exports the tools. Never addon.json."),
    services: z.record(z.string(), z.any()).optional().describe("Services the code calls with a key, as in addon.json."),
    connection: z.any().optional().describe("A connection (MCP server) it brings, as in addon.json."),
    skills: z.array(z.string()).optional().describe("Names of the skills it brings; each needs skills/<name>/SKILL.md among the files."),
  }),
  execute: async (args, ctx) => await createAddon(args, ctx),
};
