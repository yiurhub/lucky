import { encode as gptEncode, countTokens as gptCountTokens } from 'gpt-tokenizer'

/** Exact token count for a single string. BPE-encoded so the estimate
 *  matches the provider's within a couple of percent, no network round-trip. */
export function countTokens(text: string): number {
  if (!text) return 0
  return gptEncode(text).length
}

/** Re-export of gpt-tokenizer's built-in countTokens for chat-message-aware
 *  counting (it knows about message role headers). */
export { gptCountTokens }
