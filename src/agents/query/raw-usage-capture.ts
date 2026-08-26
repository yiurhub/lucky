/** Capture raw Anthropic streaming usage from the wire.
 *
 *  LangChain ChatAnthropic's *streaming* aggregation zeroes `input_tokens` and
 *  drops `cache_read`/`cache_creation` for Anthropic-compatible providers
 *  (zhipu GLM, MiniMax, …) — verified: `llm.stream()` yields
 *  `usage_metadata.input_tokens = 0` while the raw SDK stream reports the real
 *  value. CC/Hermes never hit this; they read the raw SDK `response.usage`.
 *
 *  This taps the SDK client's `fetch` (installed via `clientOptions.fetch` in
 *  `factory/llm.ts`): for `text/event-stream` responses it `tee()`s the body —
 *  one branch feeds LangChain untouched, the other is parsed for SSE
 *  `message_start` / `message_delta` usage frames. The merged raw usage lands
 *  in a per-call holder exposed to `callModelStream`, which feeds it to
 *  `normalizeUsage` for the usage row.
 *
 *  Isolation: an `AsyncLocalStorage` holder is active only around the stream
 *  *creation* (the single `fetch` call), so concurrent turns (subagent / cron /
 *  main) each capture their own usage without a shared map or per-turn client.
 *  Best-effort: any parse error or non-SSE response is a no-op pass-through,
 *  and `callModelStream` falls back to LangChain's `usage_metadata`. */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Raw Anthropic native usage fields (subset `normalizeUsage` reads). */
export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** Per-call capture state. `settled` resolves once the SSE parse completes (or
 *  the response is non-SSE / fetch is never tapped) so the caller can drain it
 *  without racing the parser. */
export interface CaptureHolder {
  usage: RawUsage | null;
  settled: Promise<void>;
  settle: () => void;
}

const als = new AsyncLocalStorage<CaptureHolder>();

/** Create a fresh per-call holder. */
export function newCaptureHolder(): CaptureHolder {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { usage: null, settled, settle };
}

/** Run `fn` inside a capture scope so the `fetch` tap can find `holder`.
 *  Only the stream-creation call (which triggers `fetch`) needs the scope —
 *  the parser closure-captures `holder`, so the holder stays writable after
 *  the scope exits. */
export function runInCapture<T>(holder: CaptureHolder, fn: () => Promise<T>): Promise<T> {
  return als.run(holder, fn);
}

/** SSE frame → usage. `message_start.usage` carries input + cache (and, on
 *  Anthropic-compat shims, output); `message_delta.usage` carries the
 *  cumulative output. Latest-present-field wins so a real-Anthropic delta
 *  (which omits input_tokens) doesn't clobber the start. */
function recordUsage(holder: CaptureHolder, ev: any): void {
  if (!ev || typeof ev !== 'object') return;
  let u: any = null;
  if (ev.type === 'message_start') u = ev.message?.usage;
  else if (ev.type === 'message_delta') u = ev.usage;
  if (!u || typeof u !== 'object') return;
  if (!holder.usage) holder.usage = {};
  const t = holder.usage;
  if (typeof u.input_tokens === 'number') t.input_tokens = u.input_tokens;
  if (typeof u.output_tokens === 'number') t.output_tokens = u.output_tokens;
  if (typeof u.cache_read_input_tokens === 'number') t.cache_read_input_tokens = u.cache_read_input_tokens;
  if (typeof u.cache_creation_input_tokens === 'number') t.cache_creation_input_tokens = u.cache_creation_input_tokens;
}

function parseSseFrame(frame: string, holder: CaptureHolder): void {
  // An SSE frame is `field: value` lines; concatenate `data:` lines (\n-joined).
  let data: string | null = null;
  for (const line of frame.split('\n')) {
    const t = line.trimStart();
    if (t.startsWith('data:')) {
      const d = t.slice(5).replace(/^\s/, '');
      data = data === null ? d : `${data}\n${d}`;
    }
  }
  if (!data || data === '[DONE]') return;
  let ev: any;
  try {
    ev = JSON.parse(data);
  } catch {
    /* malformed frame — skip */ return;
  }
  recordUsage(holder, ev);
}

/** Consume a teed branch, parsing every complete `\n\n`-delimited SSE frame. */
async function consumeUsage(stream: ReadableStream<Uint8Array>, holder: CaptureHolder): Promise<void> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      parseSseFrame(buf.slice(0, i), holder);
      buf = buf.slice(i + 2);
    }
  }
  if (buf.trim()) parseSseFrame(buf, holder); // trailing frame without terminator
}

/** The `fetch` tap. Install on the Anthropic client via `clientOptions.fetch`.
 *  Outside a capture scope (e.g. the non-streaming client) it is a transparent
 *  pass-through. */
export function installUsageFetch(): typeof fetch {
  const realFetch = globalThis.fetch;
  return async (input, init) => {
    const res = await realFetch(input as any, init);
    const holder = als.getStore();
    if (!holder) return res;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('text/event-stream') || !res.body) {
      holder.settle();
      return res;
    }
    const [forLLM, forParse] = res.body.tee();
    void consumeUsage(forParse, holder)
      .catch(() => {})
      .finally(() => holder.settle());
    return new Response(forLLM, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}
