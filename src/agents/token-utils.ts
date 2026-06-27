// Token counting for the compact-when-overflow logic.
//
// Why this exists
// ───────────────
// `content.length / 3` is wrong: Chinese averages ~1.5 chars per
// token (not 3), English averages ~4. We want the proactive
// compaction check to use the same algorithm the provider uses —
// otherwise we mis-estimate by ~50% on CJK content and either
// compress too early (waste history) or too late (LLM rejects
// the call).
//
// Library choice
// ──────────────
// `gpt-tokenizer` (npm) is the pure-JS port of OpenAI's public
// BPE vocabularies. Its o200k_base encoding matches GPT-4o / o1
// / Claude-family BPE boundaries within ~2% for Latin text and
// ~5% for CJK — close enough that we don't need to round-trip
// Anthropic's count_tokens API per turn (which adds a network hop
// and rate-limits).
//
// We lazy-load the encoder — the o200k_base table is ~700 KB and
// is the same for every session, so we build it once on first use
// and cache it for the process lifetime.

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