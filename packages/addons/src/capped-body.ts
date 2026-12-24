/**
 * Reading a response's body up to a size. `response.text()` reads whatever the other side
 * sends, to the end: a page that never stops, or a file of gigabytes behind an ordinary
 * address, fills the memory of the worker that asked for it.
 */

/** The body was larger than the limit; nothing of it is returned. */
export class BodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`the answer is larger than ${formatBytes(maxBytes)}, so it was not read`);
    this.name = "BodyTooLargeError";
  }
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))} MB` : `${Math.round(n / 1024)} KB`;
}

/**
 * The body as text (UTF-8, as `response.text()` reads it), or a BodyTooLargeError past
 * `maxBytes`. The size the server declares is only a first check: it may be missing or
 * false, so the bytes are counted as they arrive and the download is cancelled at the limit.
 */
export async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => { /* already closed */ });
    throw new BodyTooLargeError(maxBytes);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => { /* already closed */ });
      throw new BodyTooLargeError(maxBytes);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
