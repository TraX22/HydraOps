/**
 * A model that falls into a loop writes the same block again and again until something
 * outside stops it: with a local model that is the round's time limit, many minutes later,
 * with the computer busy all that time and an error that says nothing of what happened.
 *
 * The call is made as a stream so that the text can be read while it is written. When the
 * end of what the model wrote (its answer or its reasoning) is one block repeated over and
 * over, the call is stopped at once. The request and the result the caller sees are the
 * ones of a call that is not a stream.
 */

/** A block of `period` characters found `times` in a row at the end of the text (`chars` in all). */
export interface RepeatFound {
  period: number;
  times: number;
  chars: number;
  /** Where it was: the model's reasoning or its answer. */
  where: 'reasoning' | 'answer';
}

// The repeated stretch must be at least this long, and hold the block at least this many
// times: a list with similar lines or a table does not get near either.
const MIN_SPAN = 3000;
const MIN_TIMES = 5;
// The longest block looked for. Longer ones are left to the time limit.
const MAX_PERIOD = 6000;
const KEEP = MAX_PERIOD * (MIN_TIMES + 1);
const CHECK_EVERY = 400;
const NEEDLE = 48;

/** Reads a text as it grows and says when its end is one block repeated. */
export class RepetitionWatch {
  private text = '';
  private sinceCheck = 0;

  push(delta: string): Omit<RepeatFound, 'where'> | null {
    if (!delta) return null;
    this.text += delta;
    if (this.text.length > KEEP * 2) this.text = this.text.slice(-KEEP);
    this.sinceCheck += delta.length;
    if (this.sinceCheck < CHECK_EVERY) return null;
    this.sinceCheck = 0;
    return this.check();
  }

  private check(): Omit<RepeatFound, 'where'> | null {
    const t = this.text;
    const n = t.length;
    if (n < MIN_SPAN) return null;
    // The last characters must appear earlier, one block back. A short block can hold them
    // more than once, so a few of the nearest places are tried.
    const needle = t.slice(n - NEEDLE);
    let from = n - NEEDLE - 1;
    for (let tries = 0; tries < 8 && from >= 0; tries++) {
      const at = t.lastIndexOf(needle, from);
      if (at < 0) return null;
      const period = n - NEEDLE - at;
      if (period > MAX_PERIOD) return null;
      let same = 0;
      while (n - 1 - same - period >= 0 && t[n - 1 - same] === t[n - 1 - same - period]) same++;
      const chars = same + period;
      if (chars >= Math.max(MIN_SPAN, MIN_TIMES * period)) return { period, times: Math.floor(chars / period), chars };
      from = at - 1;
    }
    return null;
  }
}

/** Off with HYDRA_LLM_REPEAT_CUT=0. */
export const repetitionCutOn = (): boolean => process.env.HYDRA_LLM_REPEAT_CUT !== '0';

/**
 * A fetch for a server that speaks OpenAI's chat completions (LM Studio, llama.cpp, Ollama).
 * A call that is not a stream is sent as one, read as it arrives and handed back as the
 * plain answer it would have been. When the model is found repeating itself, `onRepeat` is
 * called and the call ends there. A server that does not take the stream gets the call as
 * it was.
 *
 * A model that stops by itself with no answer and no tool call is asked once more: a local
 * model now and then writes its tool call inside its reasoning, where the server does not
 * read it, and the same request seldom ends that way twice.
 */
export function withRepetitionCut(baseFetch: typeof fetch, onRepeat: (found: RepeatFound) => void): typeof fetch {
  const send = async (input: any, init: any, again: boolean): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    let body: any = null;
    try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null; } catch { body = null; }
    if (!body || body.stream || !/\/chat\/completions(\?|$)/.test(url)) return baseFetch(input, init);

    const res = await baseFetch(input, { ...init, body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }) });
    if (!res.ok) {
      // A server that refuses the stream (or its options) still gets its call.
      if (res.status >= 400 && res.status < 500) { try { await res.body?.cancel(); } catch { /* nothing to free */ } return baseFetch(input, init); }
      return res;
    }
    if (!res.body || !/text\/event-stream/i.test(res.headers.get('content-type') ?? '')) return res;

    const head: any = {};
    let content = '';
    let reasoning = '';
    let reasoningKey = 'reasoning_content';
    let finish: string | null = null;
    let usage: any;
    let failure: any;
    const calls: any[] = [];
    const watch = { answer: new RepetitionWatch(), reasoning: new RepetitionWatch() };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';

    const take = (data: string): RepeatFound | null => {
      if (!data || data === '[DONE]') return null;
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { return null; }
      if (chunk?.error) { failure = chunk; return null; }
      for (const k of ['id', 'model', 'created', 'system_fingerprint']) if (chunk[k] !== undefined && head[k] === undefined) head[k] = chunk[k];
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) return null;
      if (choice.finish_reason) finish = choice.finish_reason;
      const d = choice.delta ?? {};
      let found: RepeatFound | null = null;
      if (typeof d.content === 'string' && d.content) {
        content += d.content;
        const f = watch.answer.push(d.content);
        if (f) found = { ...f, where: 'answer' };
      }
      const thought = typeof d.reasoning_content === 'string' ? d.reasoning_content : typeof d.reasoning === 'string' ? d.reasoning : '';
      if (thought) {
        if (typeof d.reasoning_content !== 'string') reasoningKey = 'reasoning';
        reasoning += thought;
        const f = watch.reasoning.push(thought);
        if (f) found = { ...f, where: 'reasoning' };
      }
      for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
        const i = Number.isInteger(tc?.index) ? tc.index : calls.length;
        const call = (calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) call.id = tc.id;
        if (tc.type) call.type = tc.type;
        if (tc.function?.name) call.function.name += tc.function.name;
        if (typeof tc.function?.arguments === 'string') call.function.arguments += tc.function.arguments;
      }
      return found;
    };

    for (;;) {
      const { done, value } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = done ? '' : lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const found = take(line.slice(5).trim());
        if (found) {
          try { await reader.cancel(); } catch { /* the server is told below anyway */ }
          onRepeat(found);
          throw new Error(`The model repeated the same ${found.period} characters ${found.times} times in its ${found.where}.`);
        }
      }
      if (done) break;
    }

    if (failure) return new Response(JSON.stringify(failure), { status: 500, headers: { 'content-type': 'application/json' } });
    const message: any = { role: 'assistant', content: content || null };
    if (reasoning) message[reasoningKey] = reasoning;
    const made = calls.filter(Boolean);
    // An answer with nothing in it is told apart from one lost on the way.
    if (!content && !made.length) {
      // Out of tokens is not a slip: asking again would end the same way.
      const retry = !again && finish !== "length" && !init?.signal?.aborted;
      console.warn(`[LLM] The local model ended with no answer and no tool call (${reasoning.length} characters of reasoning, finish_reason ${finish ?? "none"})${retry ? ": asking once more" : ""}.`);
      if (retry) return send(input, init, true);
    }
    if (made.length) message.tool_calls = made;
    const whole = {
      ...head,
      object: 'chat.completion',
      choices: [{ index: 0, message, logprobs: null, finish_reason: finish ?? (made.length ? 'tool_calls' : 'stop') }],
      ...(usage ? { usage } : {}),
    };
    const headers = new Headers(res.headers);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(JSON.stringify(whole), { status: 200, headers });
  };
  return ((input: any, init?: any) => send(input, init, false)) as typeof fetch;
}
