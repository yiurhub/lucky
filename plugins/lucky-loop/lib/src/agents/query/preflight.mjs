import { init_config, loadConfig } from "../../config/index.mjs";
import { compactionThresholdTokens } from "../core/compression-constants.mjs";
import { shouldCompress } from "../core/compression-state.mjs";
import { runCompaction } from "./compact.mjs";
import { contextTokens } from "./turn.mjs";
//#region src/agents/query/preflight.ts
init_config();
const MAX_PREFLIGHT_PASSES = 3;
async function* runPreflightCompress(state, ctx, opts) {
	const sid = state.sessionId;
	const threshold = compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, loadConfig().compaction.threshold);
	const attempts = state.metadata?.compressionAttempts ?? 0;
	if (opts.signal?.aborted || !shouldCompress(sid, contextTokens(state.messages), threshold, attempts)) return;
	for (let pass = 0; pass < MAX_PREFLIGHT_PASSES; pass++) {
		if (opts.signal?.aborted) return;
		const before = {
			count: state.messages.length,
			tokens: contextTokens(state.messages)
		};
		yield {
			type: "tips",
			data: {
				content: "Compacting…",
				type: "info"
			},
			msg_id: "",
			conversation_id: sid
		};
		const c = yield* runCompaction(state, ctx, opts);
		yield {
			type: "tips",
			data: {
				content: "Compaction complete",
				type: "info"
			},
			msg_id: "",
			conversation_id: sid
		};
		if (c.metadata) state.metadata = {
			...state.metadata,
			...c.metadata
		};
		if (c.messages) state.messages = c.messages;
		if (!c.compacted) return;
		state.metadata = {
			...state.metadata,
			compressionAttempts: attempts + pass + 1
		};
		const after = {
			count: state.messages.length,
			tokens: contextTokens(state.messages)
		};
		if (after.tokens >= before.tokens && after.count >= before.count) return;
		if (after.tokens <= threshold) return;
	}
}
//#endregion
export { runPreflightCompress };
