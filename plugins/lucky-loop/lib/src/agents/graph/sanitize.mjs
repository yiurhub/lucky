import { getMsgType, rebuildMessage } from "./types.mjs";
import { RemoveMessage, ToolMessage } from "@langchain/core/messages";
//#region src/agents/graph/sanitize.ts
function ensureSystemFirst(msgs) {
	const valid = msgs.filter((m) => m && typeof m === "object" && (getMsgType(m) || m._getType?.() || m.kwargs || m.lc));
	const nonSystem = valid.filter((m) => getMsgType(m) !== "system");
	const lastSystem = [...valid].reverse().find((m) => getMsgType(m) === "system");
	const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
	const out = [];
	for (const m of clean) {
		const r = rebuildMessage(m);
		if (r) out.push(r);
	}
	return out;
}
/** Enforce the tool-call pairing invariant on a message list so the LLM
*  provider never sees a malformed tool turn (Anthropic / OpenAI reject
*  these with error 2013, "tool call result does not follow tool call"):
*  (1) every ToolMessage's tool_call_id must match a tool_use some AIMessage
*  declared — orphan results are dropped and purged from the checkpoint;
*  (2) every tool_use must be followed by exactly one ToolMessage — a
*  missing result is backfilled with a stub, duplicate results collapse.
*
*  Tool-use ids are read from `m.tool_calls`, `m.additional_kwargs.tool_calls`
*  (older Anthropic v0), or `m.content[]` blocks of type "tool_use"
*  (LangChain v1 output). Reading a content block also backfills
*  `m.tool_calls` so downstream nodes see a consistent shape.
*
*  Returns the repaired array plus RemoveMessage entries for dropped tool
*  messages so the caller can emit them in its state update and purge the
*  persisted checkpoint. Exported so subgraphs (task/cron executors) apply
*  the same repair — they invoke the LLM directly, bypassing callModel. */
function sanitizeToolMessages(messages) {
	const readToolCallId = (m) => m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.additional_kwargs?.tool_call_id;
	const msgId = (m) => m.id ?? m.lc_kwargs?.id;
	/** Tool-use ids an AIMessage declares, plus backfill entries when
	*  tool_use blocks live in `m.content` but are missing from `m.tool_calls`.
	*  Pass 2 clones the AIMessage with the merged list so we never mutate
	*  the persisted checkpoint in place (an in-place push would accumulate
	*  across turns). */
	const declaredIds = (m) => {
		const ids = [];
		const push = (id) => {
			if (id && !ids.includes(id)) ids.push(id);
		};
		for (const tc of m.tool_calls ?? []) push(tc?.id);
		for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
		const backfill = [];
		if (Array.isArray(m.content)) {
			const existingIds = new Set(ids);
			for (const block of m.content) if ((block?.type === "tool_use" || block?.type === "server_tool_use") && block.id) {
				push(block.id);
				if (!existingIds.has(block.id)) {
					backfill.push({
						id: block.id,
						name: block.name,
						args: block.input
					});
					existingIds.add(block.id);
				}
			}
		}
		return {
			ids,
			backfill
		};
	};
	const declared = /* @__PURE__ */ new Map();
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i];
		if (getMsgType(m) !== "ai") continue;
		const { ids } = declaredIds(m);
		if (ids.length) declared.set(i, new Set(ids));
	}
	const out = [];
	const removals = [];
	const seenResults = /* @__PURE__ */ new Map();
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i];
		const tcid = readToolCallId(m);
		if (tcid) {
			let declaredHere = false;
			for (const [aiIdx, ids] of declared) if (ids.has(tcid)) {
				declaredHere = true;
				break;
			}
			if (!declaredHere) {
				const id = msgId(m);
				if (id) removals.push(new RemoveMessage({ id }));
				continue;
			}
			if (seenResults.get(tcid) !== void 0) {
				const id = msgId(m);
				if (id) removals.push(new RemoveMessage({ id }));
				continue;
			}
			seenResults.set(tcid, i);
		}
		if (getMsgType(m) === "ai") {
			const { ids, backfill } = declaredIds(m);
			const tcArr = m.tool_calls ?? [];
			const have = new Set(tcArr.map((tc) => tc.id));
			const merged = [...tcArr];
			for (const bf of backfill) if (!have.has(bf.id)) merged.push({
				id: bf.id,
				name: bf.name,
				args: bf.args
			});
			if (merged.length !== tcArr.length) {
				const cloned = new m.constructor({
					...m,
					tool_calls: merged
				});
				out.push(cloned);
				continue;
			}
		}
		out.push(m);
	}
	const rebuilt = [];
	for (let i = 0; i < out.length; i++) {
		const m = out[i];
		rebuilt.push(m);
		if (getMsgType(m) !== "ai") continue;
		for (const id of declaredIds(m).ids) if (!seenResults.has(id)) rebuilt.push(new ToolMessage({
			content: "(no result)",
			tool_call_id: id
		}));
	}
	return {
		messages: rebuilt,
		removals
	};
}
/** Drop compaction-summary markers that should never reach the LLM's input
*  (a few helper libraries print "[summary: ...]" tokens that pollute the
*  context). Pure regex; cheap. */
function stripCompactionMarkers(text) {
	return text.replace(/\[summary:[^\]]*\]/g, "").trim();
}
//#endregion
export { ensureSystemFirst, sanitizeToolMessages, stripCompactionMarkers };
