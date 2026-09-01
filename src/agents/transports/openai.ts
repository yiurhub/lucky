import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { sanitizeContentBlocks } from '../core/message-filter.js';
import type { ProviderTransport } from './base.js';

/**
 * OpenAI-compatible transport — config `api` values routed through
 * ChatOpenAI ("openai", "openai-responses", "ollama", …).
 *
 * @langchain/openai's message converter has two paths. The legacy one emits
 * a message's raw `content` blocks verbatim, so an Anthropic-origin
 * `tool_use` block — or a typeless streaming fragment left in a prior turn's
 * AIMessageChunk — reaches the wire and the provider rejects it
 * (`400 messages[N].content[M].type`). The STANDARD path, selected
 * per-message by `response_metadata.output_version === "v1"`, normalizes
 * blocks through the canonical content-block layer and keeps only valid
 * parts. We opt every array-content message into that path. There is no
 * hand-rolled block-type whitelist here: the filter is LangChain's own, and
 * tool calls survive in `AIMessage.tool_calls`, which both adapters rebuild
 * `tool_use` from — so nothing is lost.
 *
 * Second concern: MiniMax / GLM / some OpenAI-compatible proxies enforce
 * the protocol strictly — every `role=tool` message's `tool_call_id` MUST
 * be declared in the immediately-preceding `role=assistant` message's
 * `tool_calls[]`, or they reject with `400 tool result's tool id ... not
 * found`. sanitizeToolMessages (nodes.ts) backfills tool_use blocks from
 * `m.content` into `m.tool_calls`, but ChatOpenAI's converter can still
 * drop ids when the assistant message was built from chunked tool_call
 * fragments (the per-chunk id lands in `additional_kwargs.tool_calls`,
 * not the top-level `tool_calls`). We do a final pass: for every tool
 * message, ensure the closest preceding assistant message carries an
 * entry in `tool_calls` with the same id; clone the AI message so we
 * never mutate the persisted checkpoint.
 *
 * Third concern (H-track): even the standard LangChain path doesn't
 * whitelist block *fields*. SDK response objects routinely leak
 * output-only attributes (`parsed_output`, `citations: null`, `caller` on
 * `tool_use`, …) that the input schema rejects as `Extra inputs are not
 * permitted`. Hermes's `_sanitize_replay_block` (agent/anthropic_adapter.py:1858)
 * rebuilds each block type with only the fields the schema allows. We
 * reuse that helper via `sanitizeContentBlocks` before the standard-path
 * opt-in so a single malformed sibling doesn't kill the request.
 */
const STANDARD_OUTPUT_VERSION = 'v1';

/** Return a CLONE of `m` opted into LangChain's standard converter path.
 *  The clone preserves the message's prototype (so the converter's
 *  AIMessage.isInstance check and the `contentBlocks` getter still resolve)
 *  and all own fields, merging only the version flag into
 *  `response_metadata`. The original checkpoint object is never touched. */
function withStandardPath(m: BaseMessage): BaseMessage {
  const raw = m as any;
  return Object.assign(Object.create(Object.getPrototypeOf(m)), m, {
    response_metadata: { ...(raw.response_metadata ?? {}), output_version: STANDARD_OUTPUT_VERSION },
  }) as BaseMessage;
}

function isAi(m: any): boolean {
  const t = typeof m?._getType === 'function' ? m._getType() : m?.type;
  return t === 'ai';
}
function isTool(m: any): boolean {
  const t = typeof m?._getType === 'function' ? m._getType() : m?.type;
  return t === 'tool';
}
function readToolCallId(m: any): string | undefined {
  return m?.tool_call_id ?? m?.lc_kwargs?.tool_call_id ?? m?.additional_kwargs?.tool_call_id;
}
function declaredIds(m: any): Set<string> {
  const ids = new Set<string>();
  for (const tc of m?.tool_calls ?? []) if (tc?.id) ids.add(tc.id);
  for (const tc of m?.additional_kwargs?.tool_calls ?? []) if (tc?.id) ids.add(tc.id);
  if (Array.isArray(m?.content)) {
    for (const b of m.content) {
      if ((b?.type === 'tool_use' || b?.type === 'server_tool_use') && b.id) ids.add(b.id);
    }
  }
  return ids;
}

/** Scan forward, backfilling any ai message whose declared tool-call ids
 *  don't cover a following tool message's id. Returns a new array; the
 *  input is not mutated (clone via AIMessage constructor). The `name` +
 *  `args` fields on the backfilled entry are best-effort — if the AI
 *  message's content blocks already name the tool, we lift that; else
 *  we set placeholders the converter tolerates (some providers reject
 *  empty args, so we hand back `{}` which OpenAI accepts). */
function backfillAiToolCalls(messages: BaseMessage[]): BaseMessage[] {
  let touched = false;
  const out: BaseMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as any;
    out.push(m);
    if (!isAi(m)) continue;
    // Collect ids the upcoming tool messages expect from this AI message.
    const own = declaredIds(m);
    const needed = new Set<string>();
    for (let j = i + 1; j < messages.length; j++) {
      const n = messages[j] as any;
      if (isAi(n)) break; // stop at the next assistant — its own tool_calls cover its tool results
      if (isTool(n)) {
        const tcId = readToolCallId(n);
        if (tcId && !own.has(tcId)) needed.add(tcId);
      }
    }
    if (needed.size === 0) continue;
    // Look up name/args from any matching tool_use block in the AI content.
    const toolCalls = [...(m.tool_calls ?? [])];
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if ((b?.type === 'tool_use' || b?.type === 'server_tool_use') && b.id && needed.has(b.id)) {
          toolCalls.push({ id: b.id, name: b.name, args: b.input ?? {} });
        }
      }
    }
    // Anything still uncovered gets a placeholder so the provider sees the id.
    for (const id of needed) {
      if (!toolCalls.some((tc) => tc.id === id)) {
        toolCalls.push({ id, name: '_backfilled', args: {} });
      }
    }
    const clone = new AIMessage({
      content: m.content,
      id: m.id,
      name: m.name,
      additional_kwargs: m.additional_kwargs,
      response_metadata: m.response_metadata,
      tool_calls: toolCalls,
      usage_metadata: m.usage_metadata,
    });
    out[out.length - 1] = clone;
    touched = true;
  }
  return touched ? out : messages;
}

export const openaiTransport: ProviderTransport = {
  apiMode: 'openai',
  prepareMessages(messages: BaseMessage[]): BaseMessage[] {
    let out = messages;
    out = backfillAiToolCalls(out);
    // Hermes-track field whitelist — see the header comment. Catches
    // siblings on otherwise-valid blocks (e.g. a `tool_use` with an
    // output-only `caller` field), which reach the wire unmodified in
    // both the legacy and standard converter paths and the input
    // schema rejects as `400 messages[N].content[M].type`. Pure.
    out = sanitizeContentBlocks(out);
    let touched = false;
    out = out.map((m) => {
      const raw = m as any;
      if (Array.isArray(raw.content) && raw.response_metadata?.output_version !== STANDARD_OUTPUT_VERSION) {
        touched = true;
        return withStandardPath(m);
      }
      return m;
    });
    return touched || out !== messages ? out : messages;
  },
};
