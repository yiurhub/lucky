import { inflateMessages } from "../../services/session/blobs.mjs";
import { readLatestCheckpoint } from "../checkpoint/read.mjs";
import { persistCheckpoint } from "../checkpoint/write.mjs";
import "../checkpoint/index.mjs";
import { rebuildMessage } from "../graph/types.mjs";
import { applyMessagesReducer } from "./reducer.mjs";
//#region src/agents/coordinator/state.ts
async function getAgentState(sessionId) {
	const r = readLatestCheckpoint(sessionId);
	if (!r) return void 0;
	const cv = r.checkpoint?.channel_values ?? {};
	if (cv.messages && !Array.isArray(cv.messages)) cv.messages = [];
	if (Array.isArray(cv.messages)) cv.messages = (await inflateMessages(sessionId, cv.messages)).map(rebuildMessage).filter(Boolean);
	return {
		values: cv,
		next: [],
		tasks: [],
		config: { configurable: { thread_id: sessionId } },
		metadata: r.metadata
	};
}
async function updateAgentState(sessionId, values, asNode) {
	const cv = { ...readLatestCheckpoint(sessionId)?.checkpoint?.channel_values ?? {} };
	for (const [k, v] of Object.entries(values)) if (k === "messages") cv.messages = applyMessagesReducer(Array.isArray(cv.messages) ? cv.messages : [], v);
	else if (k === "errors") cv.errors = [...cv.errors ?? [], ...Array.isArray(v) ? v : []];
	else if (k === "metadata") cv.metadata = {
		...cv.metadata ?? {},
		...v
	};
	else cv[k] = v;
	await persistCheckpoint(sessionId, cv, {
		source: "updateState",
		asNode
	});
	return { values: cv };
}
//#endregion
export { getAgentState, updateAgentState };
