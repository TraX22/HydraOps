import { z } from "zod";
import { HydraTool, ToolContext } from "../../types.js";

// services_list and services_install — the services HydraOps runs in Docker for the user
// (granted together: `services` in tools.md).
//
// A service is a recipe of HydraOps' catalog: an image pinned by its digest, run on a network
// of its own that reaches neither this computer nor the LAN, and the web only through a filter.
// An agent never drives Docker: it can read what the catalog offers and what is installed,
// and propose one recipe by its id. Every proposal waits for the user's approval on a card that
// shows the image, its size, its port and whether it goes out to the web; HydraOps installs it.

const apiUrl = () => (process.env.HYDRA_API_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");

async function getJson(route: string): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const r = await fetch(`${apiUrl()}/api${route}`, { signal: AbortSignal.timeout(30_000) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  } catch (e: any) {
    return { ok: false, status: 0, data: { detail: String(e?.message ?? e) } };
  }
}

export const servicesListTool: HydraTool = {
  name: "services_list",
  title: "Services: list",
  risk: {},
  description:
    "List the services HydraOps can run in Docker for the user (its catalog: a search engine, a database…) and the ones installed, with their state and local address. Read it before proposing one with services_install.",
  schema: z.object({}),
  execute: async () => {
    const r = await getJson("/services");
    if (!r.ok) return `The services could not be read: ${r.data?.detail ?? r.data?.error ?? `HTTP ${r.status}`}`;
    const d = r.data;
    const lines: string[] = [];
    lines.push(d.engine?.available ? `Engine: ${d.engine.detail}.` : `Engine: not available. ${d.engine?.detail ?? ""} Nothing can be installed until it is.`);
    const installed: any[] = d.installed ?? [];
    lines.push(installed.length ? "Installed:" : "Installed: none.");
    for (const s of installed) lines.push(`- ${s.id} (${s.name} ${s.version}): ${s.state}${s.url ? `, at ${s.url}` : ""}${s.internet === "web" ? ", goes out to the web through HydraOps' filter" : ", no internet"}`);
    const have = new Set(installed.map((s) => s.id));
    const offer: any[] = (d.catalog ?? []).filter((s: any) => !have.has(s.id));
    if (d.catalogError) lines.push(`Catalog: could not be read (${d.catalogError}).`);
    else {
      lines.push(offer.length ? "In the catalog, not installed:" : "In the catalog: nothing else.");
      for (const s of offer) lines.push(`- ${s.id}: ${s.name}. ${s.description} (≈ ${s.sizeMB} MB, ${s.internet === "web" ? "goes out to the web" : "no internet"}, ${s.license})`);
    }
    return lines.join("\n");
  },
};

async function installProposed(args: any, ctx?: ToolContext): Promise<string> {
  const id = String(args?.id ?? "").trim();
  // This runs only once the user approved the call on its card. The API is told WHICH
  // approval: it installs what that held call names, and takes nothing from here.
  if (!ctx?.approvedActionId) return "The service was not installed: this call is not running under an approval of the user's. Propose it again.";
  let r: Response;
  try {
    r = await fetch(`${apiUrl()}/api/services/proposed/install`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(25 * 60_000),
      body: JSON.stringify({ actionId: ctx.approvedActionId }),
    });
  } catch (e: any) {
    return `The service was not installed: HydraOps did not answer (${e?.message ?? e}).`;
  }
  const data: any = await r.json().catch(() => ({}));
  if (r.ok && data?.success) {
    const s = data.service ?? {};
    return `Service "${id}" installed and running${s.hostPort ? ` at http://127.0.0.1:${s.hostPort}` : ""}${s.internet === "web" ? "; it goes out to the web only through HydraOps' filter" : "; it has no internet"}. Tell the user; they manage it in Tools → Docker.`;
  }
  const why: Record<string, string> = {
    not_in_catalog: `there is no service "${id}" in the catalog. Read services_list.`,
    installed: `"${id}" is already installed.`,
    no_engine: `Docker is not available on this computer (${data?.detail ?? ""}). Tell the user to install or start it.`,
    not_approved: "HydraOps has no approval of the user's for this proposal. Propose it again.",
  };
  return `The service was not installed: ${why[String(data?.error)] ?? `${data?.error ?? `HTTP ${r.status}`}${data?.detail ? ` (${data.detail})` : ""}`}`;
}

export const servicesInstallTool: HydraTool = {
  name: "services_install",
  title: "Services: install",
  // Every proposal waits for the user, whatever the task read and the security mode.
  risk: { sensitive: true, approval: "always" },
  description:
    "Propose installing a service of HydraOps' catalog in Docker, by its id from services_list. The user approves it on a card that shows the image, its size, its port and whether it goes out to the web; then HydraOps installs and starts it. Only catalog services: you cannot run any other container.",
  schema: z.object({
    id: z.string().min(2).max(40).describe("The service's id, as services_list shows it (e.g. searxng)."),
    reason: z.string().max(400).optional().describe("Why the user would want it, in one sentence: it is shown on the card."),
  }),
  execute: async (args, ctx) => await installProposed(args, ctx),
};

export const servicesTools: HydraTool[] = [servicesListTool, servicesInstallTool];
