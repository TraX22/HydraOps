/**
 * LM Studio's own REST API (/api/v1, LM Studio 0.4.0 and later): the models it has on
 * disk, loading one and unloading the others. The OpenAI-compatible API it also serves
 * (/v1) is what the workers talk to; it lists models but cannot load or unload them.
 */

export interface LmStudioModel {
  /** LM Studio's identifier of the model: what is sent to load it and to chat with it. */
  key: string;
  name: string;
  sizeBytes: number | null;
  maxContext: number | null;
  /** The context its instance in memory was loaded with; null when it is not loaded. */
  context: number | null;
  vision: boolean;
  /** False when LM Studio says the model was not trained to call tools. */
  toolUse: boolean;
  loaded: boolean;
  /** Ids of its instances in memory (needed to unload them). */
  instances: string[];
}

export type LmStudioErrorCode = "not_configured" | "unreachable" | "unauthorized" | "unknown_model" | "failed";

export class LmStudioError extends Error {
  constructor(public code: LmStudioErrorCode, message: string) { super(message); }
}

/**
 * The server's address without the API path a user may have pasted with it
 * ("http://127.0.0.1:1234/v1" → "http://127.0.0.1:1234"). Empty when it is not http(s).
 */
export function lmStudioBase(raw: string): string {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    const path = u.pathname.replace(/\/+$/, "").replace(/\/(api\/)?v\d+$/, "");
    return u.origin + path;
  } catch { return ""; }
}

/**
 * The context to load models with, as the settings hold it: a number of tokens, or null for
 * "LM Studio decides" (empty, or anything that is not a sensible number).
 */
export function parseLmStudioContext(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{4,7}$/.test(text)) return null;
  const n = Number(text);
  return n >= 2048 ? n : null;
}

/** The context one model is asked to load with: the chosen one, or the model's own maximum when it takes less. */
export function contextToLoad(wanted: number | null, maxContext: number | null): number | null {
  if (!wanted) return null;
  return maxContext && maxContext < wanted ? maxContext : wanted;
}

const LIST_WAIT_MS = 8_000;
const UNLOAD_WAIT_MS = 60_000;
/** A large model read from a slow disk takes minutes to load. */
const LOAD_WAIT_MS = 15 * 60_000;

async function call(base: string, token: string, method: "GET" | "POST", path: string, body: unknown, waitMs: number): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(waitMs),
    });
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    throw new LmStudioError("unreachable", timedOut ? "LM Studio did not answer in time" : "LM Studio is not answering at that address");
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON: reported below as it came */ }
  if (res.ok) return data;
  if (res.status === 401 || res.status === 403) throw new LmStudioError("unauthorized", "LM Studio refused the API token");
  const said = data?.error?.message ?? (typeof data?.error === "string" ? data.error : data?.message) ?? text;
  throw new LmStudioError("failed", `LM Studio answered ${res.status}: ${String(said).replace(/\s+/g, " ").slice(0, 300)}`);
}

/** The language models LM Studio has on disk (embedding models are left out), A to Z. */
export async function listLmStudioModels(base: string, token: string): Promise<LmStudioModel[]> {
  const data = await call(base, token, "GET", "/api/v1/models", undefined, LIST_WAIT_MS);
  const rows: any[] = Array.isArray(data?.models) ? data.models : [];
  return rows
    .filter((m) => m?.type === "llm" && typeof m?.key === "string" && m.key)
    .map((m): LmStudioModel => {
      const loaded: any[] = Array.isArray(m.loaded_instances) ? m.loaded_instances : [];
      const instances = loaded.map((i: any) => i?.id).filter((id: any) => typeof id === "string" && id);
      const context = loaded[0]?.config?.context_length;
      return {
        key: m.key,
        name: typeof m.display_name === "string" && m.display_name ? m.display_name : m.key,
        sizeBytes: Number.isFinite(m.size_bytes) ? m.size_bytes : null,
        maxContext: Number.isFinite(m.max_context_length) ? m.max_context_length : null,
        context: instances.length > 0 && Number.isFinite(context) ? context : null,
        vision: m.capabilities?.vision === true,
        // Only an explicit "no" is a warning: a model with no capabilities listed is not known to lack it.
        toolUse: m.capabilities?.trained_for_tool_use !== false,
        loaded: instances.length > 0,
        instances,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * Makes `key` the one language model in memory: every other loaded language model is
 * unloaded first, always, and then `key` is loaded unless it already is. When an unload
 * fails nothing is loaded, so two large models never end up in memory together.
 *
 * `context` is the number of tokens to load it with (null: LM Studio decides). LM Studio sets
 * it when a model is loaded, so a model already in memory keeps the one it has unless `reload`
 * asks for it to be unloaded and loaded again.
 */
export async function switchLmStudioModel(
  base: string, token: string, key: string, opts: { context?: number | null; reload?: boolean } = {},
): Promise<{ model: LmStudioModel; unloaded: string[]; loadedNow: boolean }> {
  const models = await listLmStudioModels(base, token);
  const target = models.find((m) => m.key === key);
  if (!target) throw new LmStudioError("unknown_model", "LM Studio has no model with that key");

  const unloaded: string[] = [];
  for (const other of models) {
    if (other.key === key) continue;
    for (const instance of other.instances) {
      await call(base, token, "POST", "/api/v1/models/unload", { instance_id: instance }, UNLOAD_WAIT_MS);
      unloaded.push(instance);
    }
  }
  const reload = opts.reload === true && target.loaded;
  if (reload) {
    for (const instance of target.instances) {
      await call(base, token, "POST", "/api/v1/models/unload", { instance_id: instance }, UNLOAD_WAIT_MS);
      unloaded.push(instance);
    }
  }
  const loadedNow = !target.loaded || reload;
  const context = contextToLoad(opts.context ?? null, target.maxContext);
  if (loadedNow) await call(base, token, "POST", "/api/v1/models/load", { model: key, ...(context ? { context_length: context } : {}) }, LOAD_WAIT_MS);
  return { model: { ...target, loaded: true, context: loadedNow ? context : target.context }, unloaded, loadedNow };
}
