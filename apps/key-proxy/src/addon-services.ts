/**
 * addon-services.ts — the keys of the services an add-on's code calls.
 *
 * An add-on's tool asks for `/addon/<folder>/<service>/<path>`; the request goes to that
 * service's address with the path under it, with the headers that carry its key filled in
 * from the key store. Which services exist, where each one is and which headers it takes is
 * read from a file the API writes next to the key store (see @hydraops/config
 * addon-services.ts), from each add-on's `addon.json`: nothing of that is taken from the
 * request.
 *
 * - Only that address is reached: a path that would leave it is refused, and a redirect is
 *   handed back, never followed.
 * - What the caller sends as Authorization, a key header or a cookie is dropped.
 * - A key is never returned: it is only ever put in the outgoing request.
 */
import http from "node:http";
import path from "node:path";
import { stat } from "node:fs/promises";
import {
  ADDON_SERVICES_REGISTRY_FILE, KeystoreError, addonServiceId, addonServiceTarget, keyStoreDir, parseAddonServiceRegistry, readStore,
  resolveAddonServiceHeaders, type AddonServiceRegistry,
} from "@hydraops/config";
import { forwardWithKey } from "./connections.js";

const REGISTRY_PATH = path.join(keyStoreDir, ADDON_SERVICES_REGISTRY_FILE);

let cache: { mtimeMs: number; registry: AddonServiceRegistry } = { mtimeMs: -1, registry: {} };
let complaint = "";
async function loadRegistry(): Promise<AddonServiceRegistry> {
  try {
    const st = await stat(REGISTRY_PATH);
    if (st.mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs: st.mtimeMs, registry: parseAddonServiceRegistry(await readStore(REGISTRY_PATH)) };
      complaint = "";
    }
  } catch (e) {
    if (e instanceof KeystoreError) {
      // Undecryptable is not "no services": keep what was read before and say so once.
      if (complaint !== e.message) { complaint = e.message; console.error(`[key-proxy] ${e.message}`); }
      return cache.registry;
    }
    cache = { mtimeMs: -1, registry: {} };
  }
  return cache.registry;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "x-hydra-proxy-error": "1" });
  res.end(JSON.stringify(body));
}

/**
 * Answers `/addon/<folder>/<service>[/<path>][?query]`. `rest` is what follows `/addon/` in
 * the request's address; `keys` is the key store as it is now.
 */
export async function proxyAddonService(req: http.IncomingMessage, res: http.ServerResponse, rest: string, keys: Record<string, string>): Promise<void> {
  const m = /^([^/?#]+)\/([^/?#]+)(.*)$/.exec(rest);
  if (!m) return sendJson(res, 404, { error: "Unknown add-on service path" });
  const [, addon, service, under] = m;
  if (under && !under.startsWith("/") && !under.startsWith("?")) return sendJson(res, 404, { error: "Unknown add-on service path" });
  const registry = await loadRegistry();
  const id = addonServiceId(addon, service);
  const registered = Object.prototype.hasOwnProperty.call(registry, id) ? registry[id] : undefined;
  if (!registered) return sendJson(res, 404, { error: `The add-on '${addon}' has no service named '${service}'. Its addon.json must declare it under "services".` });

  const target = addonServiceTarget(registered.url, under);
  if (!target) return sendJson(res, 400, { error: `That path is not under the address of '${service}'.` });

  const resolved = resolveAddonServiceHeaders(addon, service, registered, keys);
  if ("missing" in resolved) {
    return sendJson(res, 401, { error: `The add-on '${addon}' has no key stored for '${service}' (${resolved.missing}). Add it in HydraOps, in Add-ons, on the add-on's card.`, missing: resolved.missing });
  }
  await forwardWithKey(req, res, target, resolved.headers, undefined, undefined, resolved.secrets);
}
