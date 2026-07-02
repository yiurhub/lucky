// Token counting for the proactive compaction check.
//
// `length / 3` over-estimates on Latin and under-estimates on CJK
// by enough to either compress too early or have the LLM reject the
// call. We BPE-encode instead so the estimate matches the provider's
// within a couple of percent, without a per-turn network round-trip.
//
// Encoder is lazy-loaded once per process (~700 KB BPE table) and
// shared across sessions.

import { encode as gptEncode, countTokens as gptCountTokens } from "gpt-tokenizer";

/** Exact token count for a single string. */
export function countTokens(text: string): number {
  if (!text) return 0;
  return gptEncode(text).length;
}

/** Total token count across a list of strings. Empty / undefined
 *  entries contribute 0 (not NaN) so the result is always usable. */
export function countTokensAll(texts: Array<string | undefined | null>): number {
  let total = 0;
  for (const t of texts) {
    if (!t) continue;
    total += gptEncode(t).length;
  }
  return total;
}

/** Re-export of gpt-tokenizer's built-in countTokens for callers
 *  that want chat-message-aware counting (it knows about message
 *  role headers etc.). */
export { gptCountTokens };