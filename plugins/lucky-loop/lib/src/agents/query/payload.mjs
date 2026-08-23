import { getMsgType } from "../graph/types.mjs";
import { ensureSystemFirst, sanitizeToolMessages } from "../graph/sanitize.mjs";
import { applyCacheControl, estimateTokens, stripOldImages } from "../graph/cache.mjs";
import "../graph/index.mjs";
//#region src/agents/query/payload.ts
async function preparePayload(state, ctx) {
	const rawMsgs = Array.isArray(state.messages) ? state.messages : [];
	const ordered = ensureSystemFirst(rawMsgs);
	const { messages: safeMessages, removals: orphanRemovals } = sanitizeToolMessages(ordered);
	const cached = applyCacheControl(safeMessages);
	const slimmed = stripOldImages(cached, 1);
	const inputTokens = estimateTokens(safeMessages);
	const head = slimmed.length > 0 ? [slimmed[0]] : [];
	const tailSafe = (slimmed.length > 1 ? slimmed.slice(1) : []).filter((m) => getMsgType(m) !== "system");
	return {
		messagesForLLM: [...head, ...tailSafe],
		safeMessages,
		orphanRemovals,
		inputTokens
	};
}
//#endregion
export { preparePayload };
