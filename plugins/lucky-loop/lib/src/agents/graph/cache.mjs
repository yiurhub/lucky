import { isMediaBlock } from "../../services/session/blobs.mjs";
import { countTokens } from "../../utils/token/count.mjs";
import { getMsgType } from "./types.mjs";
//#region src/agents/graph/cache.ts
/** Estimate the token cost of a message list. Sums content-string token
*  counts (BPE) plus per-tool-call metadata. The result feeds the
*  keepRecentByTokens / trimToolOutputs budget decisions. */
function estimateTokens(msgs) {
	let total = 0;
	for (const m of msgs) {
		const c = m.content;
		if (typeof c === "string") total += countTokens(c);
		else if (Array.isArray(c)) {
			for (const b of c) if (typeof b === "string") total += countTokens(b);
			else if (b && typeof b === "object") {
				if (b.type === "text") total += countTokens(b.text ?? "");
				else if (b.type === "thinking") total += countTokens(b.text ?? b.thinking ?? "");
			}
		}
		for (const tc of m.tool_calls ?? []) total += countTokens(JSON.stringify(tc?.args ?? {}));
	}
	return total;
}
/** Mark a message with provider-specific cache_control hints. Anthropic
*  honours a top-level `cache_control` on the LAST content block; OpenAI
*  uses `prompt_cache_key` style markers that we don't write here. The
*  marker is set on the system message + the last few user/assistant turns
*  so the provider caches the longest stable prefix. */
function withCacheMarker(m) {
	const c = m.content;
	if (Array.isArray(c) && c.length > 0) {
		const last = c[c.length - 1];
		if (last && typeof last === "object") {
			last.cache_control = { type: "ephemeral" };
			return m;
		}
	}
	if (typeof c === "string") m.content = [{
		type: "text",
		text: c,
		cache_control: { type: "ephemeral" }
	}];
	return m;
}
/** Mark up to the last 4 non-tool messages with cache_control so the
*  provider caches the longest stable prefix without flooding the request
*  with redundant cache hints. */
function applyCacheControl(messages) {
	const out = [...messages];
	let marked = 0;
	for (let i = out.length - 1; i >= 0 && marked < 4; i--) {
		const m = out[i];
		if (getMsgType(m) === "tool") continue;
		out[i] = withCacheMarker(m);
		marked++;
	}
	return out;
}
/** Drop image attachments from older turns, keeping only the last `keepLast`
*  (default 1). Photos from many turns ago rarely matter for the LLM's
*  next decision; their token cost dominates context growth. */
function stripOldImages(messages, keepLast = 1) {
	let kept = 0;
	const out = [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		const c = m.content;
		if (Array.isArray(c) && c.some(isMediaBlock)) {
			if (kept < keepLast) {
				out.unshift(m);
				kept++;
			} else {
				const cleaned = c.filter((b) => !isMediaBlock(b));
				const cloned = new m.constructor({
					...m,
					content: cleaned
				});
				out.unshift(cloned);
			}
		} else out.unshift(m);
	}
	return out;
}
//#endregion
export { applyCacheControl, estimateTokens, stripOldImages };
