//#region src/services/usage/normalize.ts
const ZERO = {
	inputTokens: 0,
	outputTokens: 0,
	cacheRead: 0,
	cacheWrite: 0,
	reasoningTokens: 0
};
/** Coerce a maybe-missing/alt-typed token count to a finite int (Hermes `_to_int`). */
function num(v) {
	if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
	if (typeof v === "string" && v.trim()) {
		const n = Number(v);
		if (Number.isFinite(n)) return Math.trunc(n);
	}
	return 0;
}
/** Normalize a RAW provider usage object. `apiMode` is the provider `api`
*  ("anthropic-messages" | "openai" | "codex_responses" | …). Unknown modes
*  fall through to the OpenAI Chat Completions shape. */
function normalizeUsage(responseUsage, apiMode) {
	if (!responseUsage || typeof responseUsage !== "object") return { ...ZERO };
	const mode = (apiMode ?? "").trim().toLowerCase();
	let inputTokens;
	let outputTokens;
	let cacheRead;
	let cacheWrite;
	if (mode === "anthropic_messages" || mode === "anthropic") {
		inputTokens = num(responseUsage.input_tokens);
		outputTokens = num(responseUsage.output_tokens);
		cacheRead = num(responseUsage.cache_read_input_tokens);
		cacheWrite = num(responseUsage.cache_creation_input_tokens);
	} else if (mode === "codex_responses") {
		const inputTotal = num(responseUsage.input_tokens);
		outputTokens = num(responseUsage.output_tokens);
		const details = responseUsage.input_tokens_details;
		cacheRead = num(details?.cached_tokens);
		cacheWrite = num(details?.cache_creation_tokens);
		inputTokens = Math.max(0, inputTotal - cacheRead - cacheWrite);
	} else {
		const promptTotal = num(responseUsage.prompt_tokens ?? responseUsage.input_tokens);
		outputTokens = num(responseUsage.completion_tokens ?? responseUsage.output_tokens);
		const details = responseUsage.prompt_tokens_details;
		cacheRead = num(details?.cached_tokens) || num(responseUsage.cache_read_input_tokens) || num(responseUsage.prompt_cache_hit_tokens);
		cacheWrite = num(details?.cache_write_tokens) || num(responseUsage.cache_creation_input_tokens);
		inputTokens = Math.max(0, promptTotal - cacheRead - cacheWrite);
	}
	let reasoningTokens = num(responseUsage.output_tokens_details?.reasoning_tokens);
	if (!reasoningTokens) reasoningTokens = num(responseUsage.completion_tokens_details?.reasoning_tokens);
	return {
		inputTokens,
		outputTokens,
		cacheRead,
		cacheWrite,
		reasoningTokens
	};
}
//#endregion
export { normalizeUsage };
