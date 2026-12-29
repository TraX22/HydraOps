/**
 * The request the proxy makes to a service on behalf of a caller.
 *
 * Two things a plain fetch() gets wrong here:
 *
 * - A model's answer often arrives whole, at the end. Node's fetch gives up when a response
 *   has not started within five minutes, so a long answer was cut here as "Upstream request
 *   failed" while the caller, which has its own clock for a model round (25 minutes at most),
 *   was still waiting. The wait here is longer than that clock: the caller decides.
 * - When the caller hangs up (its clock ran out, the task was cancelled), the request to the
 *   service went on to the end, with nobody to read it and the tokens still billed. It is
 *   now aborted with the caller's connection.
 */
import type http from "node:http";
import { Readable, pipeline } from "node:stream";
import { Agent } from "undici";

const UPSTREAM_WAIT_MS = 26 * 60_000;
let patient: Agent | undefined;

/** fetch for a caller's request: waits as long as a model round may take, stops when the caller is gone. */
export function fetchForCaller(res: http.ServerResponse, url: string, init: RequestInit & { duplex?: string } = {}): Promise<Response> {
  patient ??= new Agent({ headersTimeout: UPSTREAM_WAIT_MS, bodyTimeout: UPSTREAM_WAIT_MS });
  const gone = new AbortController();
  // "close" before the answer was written whole means the caller hung up.
  const onClose = () => { if (!res.writableEnded) gone.abort(new Error("the caller is gone")); };
  if (res.destroyed) onClose(); else res.once("close", onClose);
  // dispatcher is undici's option, not in the DOM types.
  return fetch(url, { ...init, signal: gone.signal, dispatcher: patient } as any);
}

/** True when a failed request failed because the caller left: nothing to report, nobody to answer. */
export const callerGone = (res: http.ServerResponse): boolean => res.destroyed && !res.writableEnded;

/** Sends a service's answer body on to the caller; a stream cut on either side ends the other, quietly. */
export function relayBody(res: http.ServerResponse, upstream: Response): void {
  if (!upstream.body) { res.end(); return; }
  pipeline(Readable.fromWeb(upstream.body as any), res, () => { /* either side ended early: both are closed by pipeline */ });
}

// ── A service that says its own key back ──
// The key is put in the request here and known nowhere else: a worker cannot take out of an
// answer what it was never told. So it is taken out here, on the way back, before the answer
// reaches the worker, the model and the task's record.

/** What stands where a key was. */
export const KEY_REMOVED = "[key removed]";
const SECRET_MIN_CHARS = 8;

/**
 * The spellings of the values `keyed` headers carry that an answer could repeat: each value
 * whole, without its scheme word (`Bearer …`), and as JSON or an address would write it.
 * Longest first, so a value that holds another is taken out whole.
 */
export function secretSpellings(...keyed: Record<string, string>[]): string[] {
  const out = new Set<string>();
  const take = (v: string) => {
    const t = v.trim();
    if (t.length < SECRET_MIN_CHARS) return;
    out.add(t);
    const json = JSON.stringify(t).slice(1, -1); if (json !== t) out.add(json);
    try { const enc = encodeURIComponent(t); if (enc !== t) out.add(enc); } catch { /* a lone surrogate: no such spelling */ }
  };
  for (const headers of keyed) for (const value of Object.values(headers)) {
    if (typeof value !== "string") continue;
    take(value);
    const bare = /^\s*[A-Za-z][\w-]*\s+(\S.*)$/.exec(value)?.[1];
    if (bare) take(bare);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every spelling of a key replaced. */
export function withoutKeys(text: string, spellings: string[]): string {
  let out = text;
  for (const s of spellings) out = out.split(s).join(KEY_REMOVED);
  return out;
}

/**
 * The same over a body that arrives in pieces. Each piece goes on at once, except an end that
 * could be the start of a key cut between two pieces: that is kept until the next piece says
 * which, or the body ends. Bytes are matched as bytes, so a body that is not text passes
 * unchanged.
 */
export function keyScrubber(spellings: string[]): TransformStream<Uint8Array, Uint8Array> {
  // latin1 keeps every byte as one character: the needles are the keys' UTF-8 bytes read the same way.
  const needles = spellings.map((s) => Buffer.from(s, "utf8").toString("latin1")).filter((s) => s.length > 0);
  let carry = "";
  const heldFrom = (text: string): number => {
    let hold = 0;
    for (const n of needles) {
      for (let k = Math.min(n.length - 1, text.length); k > hold; k--) {
        if (text.endsWith(n.slice(0, k))) { hold = k; break; }
      }
    }
    return text.length - hold;
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const text = withoutKeys(carry + Buffer.from(chunk).toString("latin1"), needles);
      const cut = heldFrom(text);
      carry = text.slice(cut);
      if (cut > 0) controller.enqueue(Buffer.from(text.slice(0, cut), "latin1"));
    },
    flush(controller) {
      if (carry) controller.enqueue(Buffer.from(carry, "latin1"));
      carry = "";
    },
  });
}

/** `upstream` with the keys taken out of its body; the same answer when there is nothing to look for. */
export function answerWithoutKeys(upstream: Response, spellings: string[]): Response {
  if (!upstream.body || !spellings.length) return upstream;
  return new Response((upstream.body as any).pipeThrough(keyScrubber(spellings)), { status: upstream.status, headers: upstream.headers });
}
