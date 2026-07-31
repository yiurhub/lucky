/** Hermes `ContextCompressor` constant table + threshold arithmetic — the
 *  numeric knobs the adaptive compression pipeline (`graph/compact.ts`) and
 *  the orchestrator (`query/compact.ts`) share. Verbatim values from
 *  `agent/context_compressor.py`; mechanism, not config (see CLAUDE.md) so
 *  they live in code, not `config.json`. */

/** Minimum tokens for the summary output. */
export const MIN_SUMMARY_TOKENS = 2000;
/** Proportion of compressed content allocated to the summary. */
export const SUMMARY_RATIO = 0.20;
/** Absolute ceiling for summary tokens (a larger summary is itself pressure). */
export const SUMMARY_TOKENS_CEILING = 10_000;

/** Chars-per-token rough estimate for budget walks. */
export const CHARS_PER_TOKEN = 4;
/** Flat token cost per attached image part (provider/dimension-agnostic ceiling). */
export const IMAGE_TOKEN_ESTIMATE = 1600;

/** Summary-LLM cooldown after a failure (auth/network/generic). */
export const SUMMARY_FAILURE_COOLDOWN_SECONDS = 600;

/** Hard char ceiling for the deterministic static fallback summary. */
export const FALLBACK_SUMMARY_MAX_CHARS = 8_000;
/** Per-turn char cap inside the static fallback. */
export const FALLBACK_TURN_MAX_CHARS = 700;
/** Auto-derived focus-topic bounds. */
export const AUTO_FOCUS_MAX_TURNS = 3;
export const AUTO_FOCUS_TURN_MAX_CHARS = 260;
export const AUTO_FOCUS_MAX_CHARS = 700;

/** Hard minimum recent-message floor kept in the tail even when the token
 *  budget is exhausted (`protect_last_n` capped so bulky tool outputs don't
 *  all survive every compaction). */
export const MAX_TAIL_MESSAGE_FLOOR = 8;

/** Models below this window get their threshold floored at the small-ctx pct. */
export const SMALL_CTX_WINDOW_LIMIT = 512_000;
export const SMALL_CTX_THRESHOLD_PERCENT = 0.75;
/** When the floored threshold would meet/exceed the window, trigger here so a
 *  small model uses most of its budget before compacting (not 100%). */
export const MIN_CTX_TRIGGER_RATIO = 0.85;

/** `protect_first_n` — extra non-system messages protected beyond the system
 *  prompt on the FIRST compaction (decays to 0 afterwards). */
export const PROTECT_FIRST_N = 3;
/** `protect_last_n` — minimum tail message count (capped by MAX_TAIL_MESSAGE_FLOOR). */
export const PROTECT_LAST_N = 20;
/** `summary_target_ratio` — tail token budget as a fraction of the threshold. */
export const SUMMARY_TARGET_RATIO = 0.20;
/** `threshold_percent` — fraction of the input budget at which compaction fires. */
export const THRESHOLD_PERCENT = 0.50;

/** Summarizer-input truncation limits (chars). Bound how much of each message
 *  the summary model sees — the budget is the summarizer's window, not the
 *  main model's. */
export const CONTENT_MAX = 6000;
export const CONTENT_HEAD = 4000;
export const CONTENT_TAIL = 1500;
export const TOOL_ARGS_MAX = 1500;
export const TOOL_ARGS_HEAD = 1200;

/** Tool-call args JSON is truncated (parse + reserialize) once it exceeds this. */
export const TOOL_ARGS_TRUNCATE_THRESHOLD = 500;
/** Tool-result content is stubbed once it exceeds this (the pre-pass bound). */
export const TOOL_RESULT_STUB_THRESHOLD = 200;

/** End marker appended to the summary so the model knows where it ends and the
 *  live tail begins (weak models otherwise read the summary as fresh input). */
export const SUMMARY_END_MARKER =
  "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---";

/** Placeholder for a pruned tool result (when no richer stub can be derived). */
export const PRUNED_TOOL_PLACEHOLDER = "[Old tool output cleared to save context space";

/** Compute the compaction trigger threshold in tokens. Small-context floor
 *  (raise-only) + degenerate-window guard so a minimum-context model still
 *  fires before the provider rejects the request. Port of Hermes
 *  `_compute_threshold_tokens` / `_effective_threshold_percent`. */
export function compactionThresholdTokens(window: number, maxOut: number, pct: number): number {
  const effWindow = Math.max(1, window - maxOut);
  const effPct = window < SMALL_CTX_WINDOW_LIMIT ? Math.max(pct, SMALL_CTX_THRESHOLD_PERCENT) : pct;
  let t = effWindow * effPct;
  if (t >= window) t = window * MIN_CTX_TRIGGER_RATIO;
  return Math.floor(t);
}
