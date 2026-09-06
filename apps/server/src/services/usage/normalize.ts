/** Canonical usage normalization — 1:1 port of Hermes `normalize_usage`
 *  (`hermes-agent/agent/usage_pricing.py:1205`). Reads the RAW provider usage
 *  object (Anthropic `message.usage` / OpenAI `token_usage`), NOT LangChain's
 *  lossy streaming `usage_metadata` (which zeroes `input_tokens` and drops the
 *  cache fields for Anthropic-compatible providers).
 *
 *  Bucket semantics (Hermes `CanonicalUsage`):
 *    - `inputTokens`  = FRESH (uncached) input
 *    - `cacheRead`    = input served from cache (hit)
 *    - `cacheWrite`   = input written to cache (creation)
 *    - `outputTokens` = generated output
 *    - `reasoningTokens` = hidden thinking billed as output
 *
 *  Three API shapes (Hermes verbatim):
 *    - Anthropic Messages: `input_tokens` is already FRESH; cache lives in the
 *      sibling `cache_read_input_tokens` / `cache_creation_input_tokens`.
 *    - Codex Responses: `input_tokens` is TOTAL; `input_tokens_details.cached_tokens`
 *      breaks the cache out → fresh = total − cache.
 *    - OpenAI Chat Completions: `prompt_tokens` is TOTAL; same derivation, plus
 *      the DeepSeek / OpenRouter top-level fallbacks Hermes carries.
 */
export interface NormalizedUsage {
  /** Fresh (uncached) input tokens — the "输入·未命中" bucket. */
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  reasoningTokens: number;
}

const ZERO: NormalizedUsage = { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, reasoningTokens: 0 };

/** Coerce a maybe-missing/alt-typed token count to a finite int (Hermes `_to_int`). */
function num(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return Math.trunc(n);
  }
  return 0;
}

/** Normalize a RAW provider usage object. `apiMode` is the provider `api`
 *  ("anthropic-messages" | "openai" | "codex_responses" | …). Unknown modes
 *  fall through to the OpenAI Chat Completions shape. */
export function normalizeUsage(responseUsage: any, apiMode?: string): NormalizedUsage {
  if (!responseUsage || typeof responseUsage !== 'object') return { ...ZERO };
  const mode = (apiMode ?? '').trim().toLowerCase();

  let inputTokens: number;
  let outputTokens: number;
  let cacheRead: number;
  let cacheWrite: number;

  if (mode === 'anthropic_messages' || mode === 'anthropic') {
    // Anthropic native: input_tokens is FRESH, cache in sibling fields.
    inputTokens = num(responseUsage.input_tokens);
    outputTokens = num(responseUsage.output_tokens);
    cacheRead = num(responseUsage.cache_read_input_tokens);
    cacheWrite = num(responseUsage.cache_creation_input_tokens);
  } else if (mode === 'codex_responses') {
    const inputTotal = num(responseUsage.input_tokens);
    outputTokens = num(responseUsage.output_tokens);
    const details = responseUsage.input_tokens_details;
    cacheRead = num(details?.cached_tokens);
    cacheWrite = num(details?.cache_creation_tokens);
    inputTokens = Math.max(0, inputTotal - cacheRead - cacheWrite);
  } else {
    // OpenAI Chat Completions: prompt_tokens is TOTAL (includes cache).
    const promptTotal = num(responseUsage.prompt_tokens ?? responseUsage.input_tokens);
    outputTokens = num(responseUsage.completion_tokens ?? responseUsage.output_tokens);
    const details = responseUsage.prompt_tokens_details;
    // Primary: OpenAI nested shape. Fallbacks: Anthropic-style top-level fields
    // some proxies (OpenRouter / Vercel AI Gateway / Cline) surface when routing
    // Claude, then DeepSeek's prompt_cache_hit_tokens. Port of cline#10266 / Hermes.
    cacheRead =
      num(details?.cached_tokens) ||
      num(responseUsage.cache_read_input_tokens) ||
      num(responseUsage.prompt_cache_hit_tokens);
    cacheWrite = num(details?.cache_write_tokens) || num(responseUsage.cache_creation_input_tokens);
    inputTokens = Math.max(0, promptTotal - cacheRead - cacheWrite);
  }

  // Reasoning tokens: Responses shape then Chat Completions shape (Hermes verbatim).
  let reasoningTokens = num(responseUsage.output_tokens_details?.reasoning_tokens);
  if (!reasoningTokens) reasoningTokens = num(responseUsage.completion_tokens_details?.reasoning_tokens);

  return { inputTokens, outputTokens, cacheRead, cacheWrite, reasoningTokens };
}
