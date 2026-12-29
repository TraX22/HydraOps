/**
 * addon-services.ts — the services an add-on's code calls with a key, and how the key stays
 * out of that code.
 *
 * An add-on's `addon.json` names each service it talks to: its address and the headers that
 * carry a key (`Authorization: Bearer {{secret:WEATHER_API_KEY}}`). The user types the key on
 * the add-on's card; it is saved in the encrypted key store. The add-on's tool asks for
 * `hydra.fetch("weather", "/v1/forecast")`, the request goes to the key-proxy, and the
 * key-proxy puts the key in it and sends it to that service's address and nowhere else. The
 * tool never holds the key, and neither does the worker it runs in.
 *
 * The same two rules as for a connection (see connection-secrets.ts):
 *  - A key belongs to one service of one add-on at one address. Its name in the key store is
 *    made from the add-on's folder, the service's name and the origin of the address, so an
 *    update that points the service at another host has no key until the user types it again.
 *  - A key does not travel in the clear over the internet: https, or plain http to this
 *    computer or the local network.
 *
 * A request can go to any path UNDER the service's address, never outside it, and a redirect
 * is handed back, not followed.
 *
 * Shared by the API (which writes the registry the key-proxy reads), the add-ons package
 * (which reads `addon.json` and builds `hydra.fetch`) and the key-proxy.
 */
import { createHash } from "node:crypto";
import {
  SECRET_NAME_RE, isConnectionHeaderName, isConnectionHeaderValue, resolveConnectionHeaders, secretRefsIn, secretUrlProblem,
  type ConnectionSecretInfo,
} from "./connection-secrets.js";

/** The file, next to the key store, where the API tells the key-proxy which services the add-ons have. */
export const ADDON_SERVICES_REGISTRY_FILE = "addon-services.json";
/** The key-proxy's path for an add-on's service: `<proxy>/addon/<folder>/<service>/<path under its address>`. */
export const ADDON_SERVICE_ROUTE = "/addon/";

/** A service's name, as the add-on's code writes it in `hydra.fetch("name", …)`. */
export const ADDON_SERVICE_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const ADDON_FOLDER_RE = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
export const ADDON_SERVICE_LIMITS = { maxServices: 6, maxHeaders: 8, maxSecrets: 6 };

/** One service as an `addon.json` declares it. */
export interface AddonService {
  /** Where it is. With `userUrl`, where it usually is: the user gives the real address. */
  url: string;
  /** True for a service each user runs at an address of their own (a Home Assistant at home). */
  userUrl?: boolean;
  /** What the interface calls it; its name when absent. */
  label?: string;
  /** The headers every request to it carries. A key is named as `{{secret:NAME}}`. */
  headers: Record<string, string>;
  /** The keys those headers name. */
  secrets: ConnectionSecretInfo[];
}

/** One service as the key-proxy needs it: where it is, and the headers its requests carry. */
export interface RegisteredAddonService {
  url: string;
  headers: Record<string, string>;
  optional: string[];
}
/** By `<folder>/<service>`. */
export type AddonServiceRegistry = Record<string, RegisteredAddonService>;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Why an address cannot be a service's, or null when it can. Besides what any address that
 * takes a key must be (https, or http to the local network), a service's address is a place
 * to append paths to: it has no query, no fragment and no user or password in it.
 */
export function addonServiceUrlProblem(url: unknown): "not_http" | "cleartext" | "not_plain" | null {
  const problem = secretUrlProblem(url);
  if (problem) return problem;
  const u = new URL(String(url));
  return u.search || u.hash || u.username || u.password ? "not_plain" : null;
}

/** An address as it is kept: without a trailing slash, so a path is appended the same way always. */
export function normalizeAddonServiceUrl(url: string): string {
  const u = new URL(url);
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/**
 * Reads the `services` of an `addon.json`. Strict: this decides where a key the user typed
 * is sent, so anything that is not plainly valid is refused with the reason.
 */
export function parseAddonServices(raw: unknown): { services: Record<string, AddonService> } | { error: string } {
  if (raw === undefined) return { services: {} };
  if (!isMap(raw)) return { error: '"services" must be a map of each service to its address and headers' };
  const entries = Object.entries(raw);
  if (entries.length > ADDON_SERVICE_LIMITS.maxServices) return { error: `"services" names more than ${ADDON_SERVICE_LIMITS.maxServices} services` };
  const services: Record<string, AddonService> = {};
  for (const [name, value] of entries) {
    const at = `services.${String(name).slice(0, 40)}`;
    if (!ADDON_SERVICE_NAME_RE.test(name)) return { error: `service name "${String(name).slice(0, 40)}" is not valid (lower case, digits, "-" and "_", starting with a letter)` };
    if (!isMap(value)) return { error: `${at} must be an object` };
    if (typeof value.url !== "string" || value.url.length > 300) return { error: `${at}.url is missing` };
    const problem = addonServiceUrlProblem(value.url);
    if (problem === "cleartext") return { error: `${at}.url must be https (plain http is only for this computer or the local network)` };
    if (problem === "not_plain") return { error: `${at}.url must be an address alone: no query, no "#" and no user or password` };
    if (problem) return { error: `${at}.url is not an http or https address` };

    const secrets: ConnectionSecretInfo[] = [];
    if (value.secrets !== undefined) {
      if (!isMap(value.secrets)) return { error: `${at}.secrets must be a map of each key to what the interface says of it` };
      const declared = Object.entries(value.secrets);
      if (declared.length > ADDON_SERVICE_LIMITS.maxSecrets) return { error: `${at}.secrets names more than ${ADDON_SERVICE_LIMITS.maxSecrets} keys` };
      for (const [secret, info] of declared) {
        if (!SECRET_NAME_RE.test(secret)) return { error: `${at}.secrets: "${String(secret).slice(0, 40)}" is not a valid name (upper case, digits and "_")` };
        const d = isMap(info) ? info : {};
        const label = str(d.label, 80);
        const helpUrl = str(d.helpUrl, 300);
        if (helpUrl && !helpUrl.startsWith("https://")) return { error: `${at}.secrets.${secret}.helpUrl must be an https address` };
        secrets.push({ name: secret, ...(label ? { label } : {}), ...(helpUrl ? { helpUrl } : {}), ...(d.optional === true ? { optional: true } : {}) });
      }
    }

    const headers: Record<string, string> = {};
    if (value.headers !== undefined) {
      if (!isMap(value.headers)) return { error: `${at}.headers must be a map` };
      const given = Object.entries(value.headers);
      if (given.length > ADDON_SERVICE_LIMITS.maxHeaders) return { error: `${at}.headers has more than ${ADDON_SERVICE_LIMITS.maxHeaders} headers` };
      for (const [h, v] of given) {
        if (!isConnectionHeaderName(h) || !isConnectionHeaderValue(v)) return { error: `${at}.headers.${String(h).slice(0, 40)} is not valid` };
        for (const ref of secretRefsIn(v)) if (!secrets.some((x) => x.name === ref)) return { error: `${at}.headers.${h} uses {{secret:${ref}}}, which ${at}.secrets does not declare` };
        // What authenticates is a key, and a key is never written in an add-on's files.
        if (/^(authorization|proxy-authorization|cookie)$/i.test(h) && !secretRefsIn(v).length) return { error: `${at}.headers.${h} must take its value from a secret` };
        if (Object.keys(headers).some((k) => k.toLowerCase() === h.toLowerCase())) return { error: `${at}.headers names ${h} twice` };
        headers[h] = v;
      }
    }
    for (const sec of secrets) {
      if (!Object.values(headers).some((v) => secretRefsIn(v).includes(sec.name))) return { error: `${at}.secrets.${sec.name} is declared and no header uses it` };
    }
    const label = str(value.label, 60);
    services[name] = { url: normalizeAddonServiceUrl(value.url), ...(value.userUrl === true ? { userUrl: true } : {}), ...(label ? { label } : {}), headers, secrets };
  }
  return { services };
}

/**
 * The name a service's key is saved under in the key store: the hash of the add-on's folder,
 * the service's name and the origin of its address tells one from another; the readable part
 * is for whoever looks at the store.
 */
export function addonKeyName(addon: string, service: string, url: unknown, secret: string): string {
  let slug = "";
  for (const ch of `${addon}_${service}`.slice(0, 200).toUpperCase()) {
    if ((ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9")) slug += ch;
    else if (slug && !slug.endsWith("_")) slug += "_";
    if (slug.length >= 24) break;
  }
  if (slug.endsWith("_")) slug = slug.slice(0, -1);
  if (!slug) slug = "ADDON";
  let origin = "";
  try { origin = new URL(String(url)).origin.toLowerCase(); } catch { /* no address: no origin */ }
  const id = createHash("sha256").update(`${addon}\n${service}\n${origin}`).digest("hex").slice(0, 16).toUpperCase();
  return `ADDON__${slug}_${id}__${secret}`;
}
/** Whether a name in the key store is the key of an add-on's service. */
export const isAddonKeyName = (name: string): boolean => /^ADDON__[A-Z0-9_]+_[0-9A-F]{16}__[A-Z][A-Z0-9_]{0,63}$/.test(name);

/** A service's place in the registry and in the key-proxy's path. */
export const addonServiceId = (addon: string, service: string): string => `${addon}/${service}`;

/**
 * The address a service is reached at: the one its `addon.json` gives, or, for a service the
 * user runs at an address of their own, the one they gave (when it is one a key may go to).
 */
export function addonServiceUrl(service: AddonService, userUrl: unknown): string {
  if (service.userUrl && typeof userUrl === "string" && userUrl.trim() && !addonServiceUrlProblem(userUrl.trim())) return normalizeAddonServiceUrl(userUrl.trim());
  return service.url;
}

/**
 * What the key-proxy is told: every service of every add-on, by `<folder>/<service>`.
 * `userUrls` holds the addresses the user gave, by the same id.
 */
export function addonServiceRegistry(addons: { folder: string; services: Record<string, AddonService> }[], userUrls: Record<string, unknown> = {}): AddonServiceRegistry {
  const out: AddonServiceRegistry = {};
  for (const a of addons) {
    for (const [name, service] of Object.entries(a.services)) {
      const id = addonServiceId(a.folder, name);
      out[id] = { url: addonServiceUrl(service, userUrls[id]), headers: service.headers, optional: service.secrets.filter((s) => s.optional).map((s) => s.name) };
    }
  }
  return out;
}

/** Reads a registry written by another process: what does not look like a service is left out. */
export function parseAddonServiceRegistry(raw: unknown): AddonServiceRegistry {
  const out: AddonServiceRegistry = {};
  if (!isMap(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    const [addon, service, more] = id.split("/");
    if (more !== undefined || !ADDON_FOLDER_RE.test(addon ?? "") || !ADDON_SERVICE_NAME_RE.test(service ?? "")) continue;
    if (!isMap(v) || typeof v.url !== "string" || !isMap(v.headers) || addonServiceUrlProblem(v.url)) continue;
    const headers: Record<string, string> = {};
    for (const [h, value] of Object.entries(v.headers)) if (isConnectionHeaderName(h) && isConnectionHeaderValue(value)) headers[h] = value;
    out[id] = { url: normalizeAddonServiceUrl(v.url), headers, optional: Array.isArray(v.optional) ? v.optional.filter((x): x is string => typeof x === "string" && SECRET_NAME_RE.test(x)) : [] };
  }
  return out;
}

/**
 * The headers a request to a service goes out with, its keys filled in from the key store:
 * `missing` names the key the user has yet to give (see resolveConnectionHeaders).
 */
export function resolveAddonServiceHeaders(addon: string, service: string, registered: RegisteredAddonService, keys: Record<string, string | undefined>): { headers: Record<string, string>; secrets: string[] } | { missing: string } {
  return resolveConnectionHeaders(service, registered, keys, (_server, url, secret) => addonKeyName(addon, service, url, secret));
}

/**
 * Where a request for `rest` (what follows the service's name in the key-proxy's path, query
 * included) goes: the service's address with that path under it. Null when the path would
 * leave the address: a ".." in any spelling, a backslash, or anything that makes the result
 * another host or a place above the service's own path.
 */
export function addonServiceTarget(baseUrl: string, rest: string): string | null {
  const q = rest.indexOf("?");
  const rawPath = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q + 1) : "";
  if (rawPath.includes("\\") || rawPath.includes("#") || /[\u0000- \u007f]/.test(rest)) return null;
  // Read the way a server would: decoded once, segment by segment.
  for (const segment of rawPath.split("/")) {
    let plain: string;
    try { plain = decodeURIComponent(segment); } catch { return null; }
    // Some servers drop what follows a ";" in a segment before reading it: "..;x" is ".." to them.
    const name = plain.split(";")[0];
    if (name === ".." || name === "." || plain.includes("/") || plain.includes("\\")) return null;
  }
  let base: URL;
  try { base = new URL(baseUrl); } catch { return null; }
  const basePath = base.pathname.replace(/\/+$/, "");
  const path = rawPath ? (rawPath.startsWith("/") ? rawPath : `/${rawPath}`) : "";
  let target: URL;
  try { target = new URL(base.origin + basePath + path + (query ? `?${query}` : "")); } catch { return null; }
  if (target.origin !== base.origin || target.username || target.password) return null;
  if (basePath && target.pathname !== basePath && !target.pathname.startsWith(basePath + "/")) return null;
  return target.href;
}
