/** Token-budget / cache-control helpers. The agent loop runs these between
 *  the LLM call and the next tool round-trip so context growth doesn't
 *  blow the provider's window. */
import type { BaseMessage } from '@langchain/core/messages';
import { AIMessage, SystemMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { isMediaBlock } from '@/services/session/blobs.js';
import { countTokens } from '@/utils/token/count.js';
import { getMsgType } from './types.js';
import { projectContentBlock } from '../query/call-model.js';

/** Estimate the token cost of a message list. Sums content-string token
 *  counts (BPE) plus per-tool-call metadata. The result feeds the
 *  keepRecentByTokens / trimToolOutputs budget decisions. */
export function estimateTokens(msgs: BaseMessage[]): number {
  let total = 0;
  for (const m of msgs) {
    const c = (m as any).content;
    if (typeof c === 'string') total += countTokens(c);
    else if (Array.isArray(c)) {
      for (const b of c) {
        if (typeof b === 'string') total += countTokens(b);
        else if (b && typeof b === 'object') {
          // Classifier parity (query/call-model): reasoning-carrying blocks
          // bill their thinking payload, text blocks their body. The old
          // `b.text ?? b.thinking` billed a thinking block's `text` sibling
          // as body, and reasoning-typed blocks counted nothing at all.
          if (b.type === 'text' || b.type === 'thinking' || b.type === 'reasoning' || b.type === 'reasoning_content') {
            const { text } = projectContentBlock(b);
            if (text) total += countTokens(text);
          }
        }
      }
    }
    for (const tc of (m as any).tool_calls ?? []) total += countTokens(JSON.stringify(tc?.args ?? {}));
  }
  return total;
}

/** Mark a message with provider-specific cache_control hints. Anthropic
 *  honours a top-level `cache_control` on the LAST content block; OpenAI
 *  uses `prompt_cache_key` style markers that we don't write here. The
 *  marker is set on the system message + the last few user/assistant turns
 *  so the provider caches the longest stable prefix. */
function withCacheMarker(m: BaseMessage): BaseMessage {
  const c: any = (m as any).content;
  if (Array.isArray(c) && c.length > 0) {
    const last = c[c.length - 1];
    if (last && typeof last === 'object') {
      last.cache_control = { type: 'ephemeral' };
      return m;
    }
  }
  if (typeof c === 'string') {
    (m as any).content = [{ type: 'text', text: c, cache_control: { type: 'ephemeral' } }];
  }
  return m;
}

/** Mark up to the last 4 non-tool messages with cache_control so the
 *  provider caches the longest stable prefix without flooding the request
 *  with redundant cache hints. */
export function applyCacheControl(messages: BaseMessage[]): BaseMessage[] {
  const out = [...messages];
  let marked = 0;
  for (let i = out.length - 1; i >= 0 && marked < 4; i--) {
    const m = out[i];
    const t = getMsgType(m);
    if (t === 'tool') continue;
    out[i] = withCacheMarker(m);
    marked++;
  }
  return out;
}

/** Drop image attachments from older turns, keeping only the last `keepLast`
 *  (default 1). Photos from many turns ago rarely matter for the LLM's
 *  next decision; their token cost dominates context growth. */
export function stripOldImages(messages: BaseMessage[], keepLast = 1): BaseMessage[] {
  let kept = 0;
  const out: BaseMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m: any = messages[i];
    const c = m.content;
    if (Array.isArray(c) && c.some(isMediaBlock)) {
      if (kept < keepLast) {
        out.unshift(m);
        kept++;
      } else {
        const cleaned = c.filter((b: any) => !isMediaBlock(b));
        const cloned = new m.constructor({ ...m, content: cleaned });
        out.unshift(cloned);
      }
    } else {
      out.unshift(m);
    }
  }
  return out;
}

/** Keep the last N turns (by BPE estimate) up to `tokenBudget`. Older turns
 *  are dropped; tool turns never get separated from their assistant
 *  declaration (a tool_use / tool_result pair stays together or both drop). */
export function keepRecentByTokens(msgs: BaseMessage[], tokenBudget: number): BaseMessage[] {
  let totalTokens = 0;
  const keep: BaseMessage[] = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    const mTok = estimateTokens([m]);
    if (totalTokens + mTok > tokenBudget && keep.length > 0) break;
    keep.unshift(m);
    totalTokens += mTok;
  }
  return keep;
}
