//#region src/agents/core/compression-constants.ts
/** Hermes `ContextCompressor` constant table + threshold arithmetic — the
*  numeric knobs the adaptive compression pipeline (`graph/compact.ts`) and
*  the orchestrator (`query/compact.ts`) share. Verbatim values from
*  `agent/context_compressor.py`; mechanism, not config (see CLAUDE.md) so
*  they live in code, not `config.json`. */
/** Minimum tokens for the summary output. */
const MIN_SUMMARY_TOKENS = 2e3;
/** Proportion of compressed content allocated to the summary. */
const SUMMARY_RATIO = .2;
/** Hard char ceiling for the deterministic static fallback summary. */
const FALLBACK_SUMMARY_MAX_CHARS = 8e3;
/** Models below this window get their threshold floored at the small-ctx pct. */
const SMALL_CTX_WINDOW_LIMIT = 512e3;
const SMALL_CTX_THRESHOLD_PERCENT = .75;
/** When the floored threshold would meet/exceed the window, trigger here so a
*  small model uses most of its budget before compacting (not 100%). */
const MIN_CTX_TRIGGER_RATIO = .85;
/** `summary_target_ratio` — tail token budget as a fraction of the threshold. */
const SUMMARY_TARGET_RATIO = .2;
/** Summarizer-input truncation limits (chars). Bound how much of each message
*  the summary model sees — the budget is the summarizer's window, not the
*  main model's. */
const CONTENT_MAX = 6e3;
const CONTENT_HEAD = 4e3;
const CONTENT_TAIL = 1500;
const TOOL_ARGS_MAX = 1500;
const TOOL_ARGS_HEAD = 1200;
/** End marker appended to the summary so the model knows where it ends and the
*  live tail begins (weak models otherwise read the summary as fresh input). */
const SUMMARY_END_MARKER = "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---";
/** Compute the compaction trigger threshold in tokens. Small-context floor
*  (raise-only) + degenerate-window guard so a minimum-context model still
*  fires before the provider rejects the request. Port of Hermes
*  `_compute_threshold_tokens` / `_effective_threshold_percent`. */
function compactionThresholdTokens(window, maxOut, pct) {
	let t = Math.max(1, window - maxOut) * (window < 512e3 ? Math.max(pct, SMALL_CTX_THRESHOLD_PERCENT) : pct);
	if (t >= window) t = window * MIN_CTX_TRIGGER_RATIO;
	return Math.floor(t);
}
//#endregion
export { CONTENT_HEAD, CONTENT_MAX, CONTENT_TAIL, FALLBACK_SUMMARY_MAX_CHARS, MIN_CTX_TRIGGER_RATIO, MIN_SUMMARY_TOKENS, SMALL_CTX_THRESHOLD_PERCENT, SMALL_CTX_WINDOW_LIMIT, SUMMARY_END_MARKER, SUMMARY_RATIO, SUMMARY_TARGET_RATIO, TOOL_ARGS_HEAD, TOOL_ARGS_MAX, compactionThresholdTokens };
