import http from "node:http";

/**
 * A POST of JSON to a HydraOps service on this computer whose answer may take many minutes.
 * `fetch` gives up on an answer that has not begun after five, whatever signal it is given; a
 * plain request waits as long as it is told. Aborting closes the connection, which is how the
 * other side knows that nobody waits any more.
 */
export function postLong(url: string, body: unknown, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<{ ok: boolean; status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body ?? {}));
    const late = AbortSignal.timeout(opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, late]) : late;
    const req = http.request(url, { method: "POST", agent: false, signal, headers: { "content-type": "application/json", "content-length": payload.length } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("error", failed);
      res.on("end", () => {
        let data: any = {};
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf-8")); } catch { /* told by the status */ }
        const status = res.statusCode ?? 0;
        resolve({ ok: status >= 200 && status < 300, status, data });
      });
    });
    const failed = (e: Error) => reject(late.aborted ? Object.assign(new Error(`No answer in ${Math.round(opts.timeoutMs / 60_000)} minutes.`), { name: "TimeoutError" }) : e);
    req.on("error", failed);
    req.end(payload);
  });
}
