/**
 * hydra.ts — what HydraOps hands the code of a user's add-on: `context.hydra`.
 *
 * `hydra.fetch(service, path, init)` is a fetch to a service the add-on's `addon.json`
 * declares under "services". The request goes to the key-proxy, which puts the service's key
 * in it and sends it to the service's address (see @hydraops/config addon-services.ts). The
 * add-on's code never holds the key: it is not in its arguments, its environment or anything
 * it can print.
 *
 * `hydra.dataDir()` is the folder where the add-on keeps what must last between tasks. Its
 * own folder in my_addons is no place for that: it is replaced when the add-on is updated,
 * and the code runs from a copy of it. Nor is the user's home: a server installation runs
 * with it read-only.
 *
 * Both are bound to the add-on the tool came from: a tool reaches its own add-on's services
 * and its own add-on's folder.
 */
import { mkdir } from 'node:fs/promises';
import nodePath from 'node:path';
import { ADDON_SERVICE_NAME_RE, ADDON_SERVICE_ROUTE, addonDataDir } from '@hydraops/config';

export interface HydraApi {
  /**
   * Calls a service of this add-on, as `fetch` would: `path` is what follows the service's
   * address ("/v1/forecast?city=Rosario"), `init` the usual method, headers and body. The
   * answer is the service's own Response. Throws, with the reason, when the service is not
   * declared, when its key was not given yet, or when the request could not be made.
   */
  fetch(service: string, path?: string, init?: RequestInit): Promise<Response>;
  /**
   * The folder of this add-on's own data: an absolute path, made if it is not there yet. What
   * is written in it stays across tasks, restarts and updates of the add-on, and goes into
   * the copies of the installation. It is the add-on's alone, named after its folder.
   */
  dataDir(): Promise<string>;
  /**
   * The settings the user gave on the add-on's card, each by its name, as its addon.json
   * declares them: the user's value, or the setting's default, or null when it has neither.
   */
  settings(): Promise<Record<string, string | number | boolean | null>>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** `context.hydra` for the tools of the add-on in `folder`, whose addon.json declares `services` (null: it has no addon.json). */
export function hydraFor(folder: string, services: string[] | null, dataRoot: string = addonDataDir): HydraApi {
  return {
    async settings(): Promise<Record<string, string | number | boolean | null>> {
      const api = (process.env.HYDRA_API_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, '');
      let r: Response;
      try { r = await fetch(`${api}/api/addons/${encodeURIComponent(folder)}/settings`, { signal: AbortSignal.timeout(15_000) }); }
      catch (e: any) { throw new Error(`hydra.settings: HydraOps did not answer (${String(e?.message ?? e).slice(0, 120)}).`); }
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`hydra.settings: ${String(data?.error ?? `HTTP ${r.status}`).slice(0, 200)}`);
      return data?.values && typeof data.values === 'object' ? data.values : {};
    },
    async dataDir(): Promise<string> {
      // The add-on's folder name, and nothing that would lead out of the data folder.
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(folder) || folder.includes('..')) throw new Error(`hydra.dataDir: '${folder}' is not a folder name an add-on's data can be kept under.`);
      const dir = nodePath.join(dataRoot, folder);
      await mkdir(dir, { recursive: true });
      return dir;
    },
    async fetch(service: string, path: string = '', init: RequestInit = {}): Promise<Response> {
      if (services === null) throw new Error(`hydra.fetch: the add-on '${folder}' has no addon.json. Declare the service there, under "services".`);
      if (typeof service !== 'string' || !ADDON_SERVICE_NAME_RE.test(service) || !services.includes(service)) {
        throw new Error(`hydra.fetch: '${String(service).slice(0, 40)}' is not a service of the add-on '${folder}'. Its addon.json declares: ${services.join(', ') || 'none'}.`);
      }
      if (typeof path !== 'string') throw new Error('hydra.fetch: the path must be text, like "/v1/items?x=1".');
      // The service's address is in addon.json; here goes only what follows it.
      if (path && !path.startsWith('/') && !path.startsWith('?')) throw new Error(`hydra.fetch: the path must start with "/" (the service's address comes from addon.json), got "${path.slice(0, 60)}".`);
      // fetch() would resolve a ".." before the request left; said here instead, as what it is.
      if (path.split('?')[0].split('/').some((seg) => { try { const p = decodeURIComponent(seg); return p === '..' || p === '.' || p.includes('/') || p.includes('\\'); } catch { return true; } })) {
        throw new Error(`hydra.fetch: that path is not under the address of '${service}'.`);
      }
      const base = (process.env.KEY_PROXY_URL || '').trim().replace(/\/$/, '');
      if (!base) throw new Error('hydra.fetch: the key-proxy is not available (KEY_PROXY_URL is not set), so the request cannot be given its key.');
      const url = `${base}${ADDON_SERVICE_ROUTE}${encodeURIComponent(folder)}/${encodeURIComponent(service)}${path}`;
      let res: Response;
      try {
        res = await fetch(url, { ...init, redirect: 'manual', signal: init.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS) });
      } catch (e: any) {
        throw new Error(`hydra.fetch: the request to '${service}' could not be made (${String(e?.cause?.code ?? e?.message ?? e).slice(0, 160)}).`);
      }
      // An answer of the key-proxy itself (no key yet, a path outside the address), not of the service.
      if (res.headers.get('x-hydra-proxy-error') === '1') {
        const body: any = await res.json().catch(() => null);
        throw new Error(`hydra.fetch: ${String(body?.error ?? `the key-proxy answered ${res.status}`).slice(0, 400)}`);
      }
      return res;
    },
  };
}
