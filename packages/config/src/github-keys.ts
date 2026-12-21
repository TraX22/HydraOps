/**
 * The user's GitHub keys.
 *
 * Each key is one token in the key store and one entry an agent's tools profile can name:
 * `github_key_01`, `github_key_02`… A key's number never changes and is not given to
 * another key, so a profile always points at the key the user chose for it.
 *
 * The first key lives under GITHUB_TOKEN, where the only key used to live; the others under
 * GITHUB_TOKEN_<number>. What the user said about each (read only, and the account GitHub
 * reported for it) is one JSON entry of the key store, so the key-proxy, which reads nothing
 * else, can refuse a write for a read-only key at the network boundary.
 */
export const GITHUB_KEYS_META = "GITHUB_KEYS";
export const GITHUB_KEY_MAX = 20;
/** The keys the card shows before the user adds any. */
export const GITHUB_KEY_DEFAULTS = ["01", "02"];

export interface GithubKeyMeta { readOnly?: boolean; account?: string }
export interface GithubKeysMeta { next: number; keys: Record<string, GithubKeyMeta> }

export const isGithubKeyId = (s: unknown): s is string => typeof s === "string" && /^(0[1-9]|1\d|20)$/.test(s);
export const githubTokenName = (id: string) => (id === "01" ? "GITHUB_TOKEN" : `GITHUB_TOKEN_${id}`);
export const githubKeyTool = (id: string) => `github_key_${id}`;
const pad = (n: number) => String(n).padStart(2, "0");

/** What the store says about the keys; anything unreadable counts as nothing said. */
export function readGithubKeysMeta(store: Record<string, string>): GithubKeysMeta {
  const meta: GithubKeysMeta = { next: GITHUB_KEY_DEFAULTS.length + 1, keys: {} };
  try {
    const raw = JSON.parse(store[GITHUB_KEYS_META] || "{}");
    for (const [id, v] of Object.entries(raw?.keys ?? {})) {
      if (!isGithubKeyId(id) || !v || typeof v !== "object") continue;
      const account = typeof (v as any).account === "string" ? (v as any).account.slice(0, 100) : undefined;
      meta.keys[id] = { ...((v as any).readOnly === true ? { readOnly: true } : {}), ...(account ? { account } : {}) };
    }
    if (Number.isInteger(raw?.next) && raw.next > meta.next) meta.next = raw.next;
  } catch { /* nothing said */ }
  for (const id of githubKeyIds(store, meta)) meta.next = Math.max(meta.next, Number(id) + 1);
  return meta;
}

export function writeGithubKeysMeta(store: Record<string, string>, meta: GithubKeysMeta): void {
  store[GITHUB_KEYS_META] = JSON.stringify(meta);
}

const hasToken = (store: Record<string, string>, id: string) => {
  const v = (store[githubTokenName(id)] || "").trim();
  return !!v && v !== "proxy";
};

/** Every key there is, in order: the two the card starts with, those the user added and any that holds a token. */
export function githubKeyIds(store: Record<string, string>, meta?: GithubKeysMeta): string[] {
  const ids = new Set<string>(GITHUB_KEY_DEFAULTS);
  for (const id of Object.keys((meta ?? { keys: {} }).keys)) ids.add(id);
  if (!meta) {
    try { for (const id of Object.keys(JSON.parse(store[GITHUB_KEYS_META] || "{}")?.keys ?? {})) if (isGithubKeyId(id)) ids.add(id); } catch { /* none */ }
  }
  for (let n = 1; n <= GITHUB_KEY_MAX; n++) if (hasToken(store, pad(n))) ids.add(pad(n));
  return [...ids].sort();
}

/** One key as the key-proxy needs it: its token and whether it may only read. */
export function githubKeyOf(store: Record<string, string>, id: string): { token: string; readOnly: boolean } {
  if (!isGithubKeyId(id)) return { token: "", readOnly: true };
  return { token: hasToken(store, id) ? store[githubTokenName(id)].trim() : "", readOnly: readGithubKeysMeta(store).keys[id]?.readOnly === true };
}

/** The keys without their tokens: which hold one and which only read. */
export function githubKeysState(store: Record<string, string>): { id: string; configured: boolean; readOnly: boolean }[] {
  const meta = readGithubKeysMeta(store);
  return githubKeyIds(store, meta).map((id) => ({ id, configured: hasToken(store, id), readOnly: meta.keys[id]?.readOnly === true }));
}

/** A new, empty key: the next number, never one that was used before. Null at the limit. */
export function addGithubKey(store: Record<string, string>): string | null {
  const meta = readGithubKeysMeta(store);
  if (meta.next > GITHUB_KEY_MAX) return null;
  const id = pad(meta.next);
  meta.keys[id] = {};
  meta.next += 1;
  writeGithubKeysMeta(store, meta);
  return id;
}

const norm = (s: string) => s.trim().replace(/\s+/g, "_").toLowerCase();
const KEY_ENTRY = /^github_key_(\d{2})$/;
/** Whether a line of a tools profile names a GitHub key. */
export const githubKeyEntry = (line: string): string | null => norm(line).match(KEY_ENTRY)?.[1] ?? null;

/**
 * The key a tools profile points at: the first `github_key_NN` it names, wherever it is in
 * the list. Only a profile that names no key at all (it says `github`, how it was written
 * before there were several keys, or only `git`) uses the first one.
 *
 * Null when a line means to name a key and does not (`github_key_2`, `github_key_99`): the
 * agent then works with no key, instead of quietly with the first.
 */
export function githubKeyOfProfile(lines: string[]): string | null {
  let named: string | null = null;
  for (const l of lines) {
    const n = norm(l);
    if (!n.startsWith("github_key")) continue;
    const id = githubKeyEntry(l);
    if (!id || !isGithubKeyId(id)) return null;
    named ??= id;
  }
  return named ?? "01";
}
