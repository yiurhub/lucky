import { getMsgType } from "../graph/types.mjs";
import "../graph/index.mjs";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
//#region src/agents/core/message-filter.ts
/** Hermes `tool_result_classification.py` NO_EFFECT_TOOL_NAMES parity —
*  tools whose interrupted/dangling execution is safe to discard (cannot
*  mutate external or session state). Unknown/plugin/MCP tools stay
*  effect-capable by default. */
const NO_EFFECT_TOOLS = /* @__PURE__ */ new Set([
	"read",
	"glob",
	"grep",
	"session_search",
	"web_search"
]);
/**
* Read-path seal for every LLM call site. Verbatim port of two proven
* upstream mechanisms:
*
*   - CC `utils/messages.ts:isNotEmptyMessage` — strip messages whose
*     content is empty or matches NO_CONTENT / INTERRUPT sentinels.
*   - Hermes `agent_runtime_helpers.py:repair_message_sequence` —
*     collapse consecutive same-role messages, drop orphan tool results.
*
* The `Received: {}` MESSAGE_COERCION_FAILURE we keep hitting is a
* LangGraph artefact: `RemoveMessage({id: undefined})` serializes as `{}`
* and survives in the checkpoint channel across turns. `safeMessagesReducer`
* in `state.ts` blocks NEW `{}` entries from being written, but LangGraph
* reads `state.messages` directly on every node entry, bypassing the reducer
* — so a `{}` already persisted in an old checkpoint survives every read
* until the next write clears it. This filter is the seal: every LLM call
* site filters through it BEFORE handing messages to the provider, so no
* `{}` ever reaches the wire regardless of what the checkpoint holds.
*
* `Array.isArray` guard runs first (corrupt `channel_values.messages` can
* be `{}` instead of `[]` — getState() throws without the guard).
*/
/** Shallow clone that keeps the BaseMessage prototype. A plain spread
*  (`{...m}`) copies own enumerable props but drops the class, so the
*  `tool_calls` getter (on BaseMessage.prototype, reads lc_kwargs) and
*  `_getType()` vanish — every AI message then looks tool_calls-less to the
*  provider adapter, orphaning every tool result (`400 tool id not found`).
*  Restoring the prototype + copying own props keeps both working. */
function cloneMessage(m) {
	const c = Object.create(Object.getPrototypeOf(m) ?? Object.prototype);
	Object.assign(c, m);
	return c;
}
const NO_CONTENT_MESSAGE = "(no content)";
const INTERRUPT_MESSAGE_FOR_TOOL_USE = "[Request interrupted by user]";
/** CC `utils/messages.ts:isNotEmptyMessage` verbatim port. Returns true
*  for messages that have meaningful content. LangGraph messages don't
*  use the `type: "progress" | "attachment" | "system"` UI discriminator
*  CC has — every LangGraph message has a `_getType` role marker. */
function isNotEmptyMessage(m) {
	if (typeof m?.content === "string") {
		const trimmed = m.content.trim();
		if (trimmed.length === 0) return false;
		if (trimmed === NO_CONTENT_MESSAGE) return false;
		if (trimmed === INTERRUPT_MESSAGE_FOR_TOOL_USE) return false;
		return true;
	}
	if (Array.isArray(m?.content)) {
		if (m.content.length === 0) return false;
		if (m.content.length > 1) return true;
		const block = m.content[0];
		if (!block || typeof block !== "object") return true;
		if (block.type !== "text") return true;
		const text = typeof block.text === "string" ? block.text.trim() : "";
		return text.length > 0 && text !== NO_CONTENT_MESSAGE && text !== INTERRUPT_MESSAGE_FOR_TOOL_USE;
	}
	return false;
}
/** CC `utils/messages.ts:isNotEmptyMessage` AND Hermes's structural
*  validator combined: keep messages that have BOTH a recognisable role
*  AND meaningful content. Anything that fails either test is dropped.
*  Structural check covers the literal `{}` symptom; content check covers
*  CC's NO_CONTENT / INTERRUPT sentinels and Hermes's `_empty_*_synthetic`
*  flagged scaffolding. */
function filterValidMessages(messages) {
	if (!Array.isArray(messages)) return [];
	return messages.filter((m) => {
		if (!m || typeof m !== "object") return false;
		if (!m.type && !m._getType && !m.kwargs && !m.content && !m.lc && !m.tool_calls) return false;
		if (!getMsgType(m)) return false;
		if (!isNotEmptyMessage(m)) return false;
		return true;
	});
}
/** Hermes `agent_runtime_helpers.py:repair_message_sequence` pass 0+1
*  port. Collapses consecutive same-role messages (rare with LangGraph's
*  paired tool result invariant, but the subagent / cron / live2d paths
*  can append two AIMessages back-to-back) and drops orphan tool results
*  whose `tool_call_id` doesn't match any preceding assistant tool_call.
*  Returns a NEW array — never mutates input. Pure, safe for hot-path. */
function repairMessageSequence(messages) {
	const valid = filterValidMessages(messages);
	if (valid.length === 0) return [];
	const declaredIds = /* @__PURE__ */ new Set();
	const merged = [];
	for (const raw of valid) {
		const t = getMsgType(raw);
		const last = merged[merged.length - 1];
		if (t === "ai" && last && getMsgType(last) === "ai") {
			const lastIds = (last.tool_calls ?? []).map((tc) => tc?.id).filter(Boolean);
			const newIds = (raw.tool_calls ?? []).map((tc) => tc?.id).filter(Boolean);
			const seen = new Set(lastIds);
			const additional = (raw.tool_calls ?? []).filter((tc) => tc?.id && !seen.has(tc.id));
			if (additional.length) last.tool_calls = [...last.tool_calls ?? [], ...additional];
			for (const id of newIds) declaredIds.add(id);
			for (const id of lastIds) declaredIds.add(id);
			const concatContent = (a, b) => {
				if (typeof a === "string" && typeof b === "string") return a + b;
				if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
				if (typeof a === "string" && Array.isArray(b)) return [{
					type: "text",
					text: a
				}, ...b];
				if (Array.isArray(a) && typeof b === "string") return [...a, {
					type: "text",
					text: b
				}];
				return b;
			};
			last.content = concatContent(last.content, raw.content);
			last.content = dedupeSignatures(last.content);
		} else {
			const cloned = cloneMessage(raw);
			merged.push(cloned);
			if (t === "ai") {
				for (const tc of raw.tool_calls ?? []) if (tc?.id) declaredIds.add(tc.id);
			}
		}
	}
	let cleaned = merged.filter((raw) => {
		if (getMsgType(raw) !== "tool") return true;
		const tcId = raw.tool_call_id;
		return typeof tcId === "string" && declaredIds.has(tcId);
	});
	cleaned = enforceToolTurnContiguity(cleaned);
	if (!cleaned.some((m) => getMsgType(m) === "human")) {
		for (let i = valid.length - 1; i >= 0; i--) {
			const m = valid[i];
			if (getMsgType(m) === "human") {
				cleaned.push(cloneMessage(m));
				return cleaned;
			}
		}
		cleaned.push(new HumanMessage({ content: "Continue from the conversation context above." }));
	}
	return cleaned;
}
/** Final tool-turn contiguity guard — the bulletproof pass that makes
*  MiniMax/OpenAI error 2013 ("tool call result does not follow tool call")
*  structurally impossible at the wire, regardless of which upstream path
*  produced the malformed sequence. Upstream (sanitize.ts Pass 3) handles
*  the common interrupted-turn case via a tail-append; this walks the full
*  sequence positionally and enforces:
*   - drops tool results whose id isn't in the immediately-preceding AI's
*     declared set (orphan from a malformed checkpoint, or a result that
*     arrives before its declaring AI);
*   - inserts stub ToolMessages for any AI tool_call_id that has no matching
*     result by the time the next non-tool message arrives (so the AI's
*     tool turn stays contiguous).
*  Cheap O(n) scan per LLM call. */
function enforceToolTurnContiguity(messages) {
	const out = [];
	let pendingIds = /* @__PURE__ */ new Set();
	const declaredIdsOf = (m) => {
		const ids = [];
		const push = (id) => {
			if (id && !ids.includes(id)) ids.push(id);
		};
		for (const tc of m.tool_calls ?? []) push(tc?.id);
		for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
		if (Array.isArray(m.content)) {
			for (const b of m.content) if ((b?.type === "tool_use" || b?.type === "server_tool_use") && b.id) push(b.id);
		}
		return ids;
	};
	for (const raw of messages) {
		const t = getMsgType(raw);
		if (t === "ai") {
			if (pendingIds.size) {
				for (const id of pendingIds) out.push(new ToolMessage({
					content: "(no result)",
					tool_call_id: id
				}));
				pendingIds = /* @__PURE__ */ new Set();
			}
			pendingIds = new Set(declaredIdsOf(raw));
			out.push(raw);
			continue;
		}
		if (t === "tool") {
			const id = raw.tool_call_id ?? raw.lc_kwargs?.tool_call_id;
			if (typeof id !== "string" || !pendingIds.has(id)) continue;
			pendingIds.delete(id);
			out.push(raw);
			continue;
		}
		if (pendingIds.size) {
			for (const id of pendingIds) out.push(new ToolMessage({
				content: "(no result)",
				tool_call_id: id
			}));
			pendingIds = /* @__PURE__ */ new Set();
		}
		out.push(raw);
	}
	if (pendingIds.size) for (const id of pendingIds) out.push(new ToolMessage({
		content: "(no result)",
		tool_call_id: id
	}));
	return out;
}
/** Hermes `replay_cleanup.py` `strip_dangling_tool_call_tail` parity. A trailing
*  assistant(tool_calls) with no matching tool results means the turn died
*  mid-call (killed server / SIGKILL) — the last persisted row is the
*  assistant that issued the calls. Unlike the normal-read contiguity guard
*  (which backfills `(no result)` stubs), recovery must not let the model
*  re-issue the call blind: side-effecting calls are kept as UNKNOWN tool
*  results ("inspect state before retrying"), read-only calls are dropped.
*  Only acts on the tail — a completed assistant→tool pair (any answers
*  present) is left untouched so mid-progress tool loops still resume. */
function stripDanglingToolCallTail(messages) {
	if (!messages.length) return messages;
	const last = messages[messages.length - 1];
	if (getMsgType(last) !== "ai") return messages;
	const tcs = last.tool_calls ?? last.additional_kwargs?.tool_calls ?? [];
	if (!tcs.length) return messages;
	if (!tcs.some((tc) => !NO_EFFECT_TOOLS.has(tc?.name ?? tc?.function?.name ?? ""))) return messages.slice(0, -1);
	const out = messages.slice();
	for (const tc of tcs) {
		const name = tc?.name ?? tc?.function?.name ?? "unknown";
		const sideEffecting = !NO_EFFECT_TOOLS.has(name);
		out.push(new ToolMessage({
			content: sideEffecting ? "[Orphan recovery: this tool may have executed before the previous turn stopped; its effect is UNKNOWN. Inspect current state before retrying.]" : "[Orphan recovery: this read-only tool did not complete and had no effect.]",
			tool_call_id: String(tc?.id ?? ""),
			name,
			additional_kwargs: { effect_disposition: sideEffecting ? "unknown" : "none" }
		}));
	}
	return out;
}
/** Anthropic input-schema guard for the AI-merge: an assistant message may
*  carry at most ONE thinking block with a `signature`. Merging consecutive
*  AIs concatenates content, so two thinking+sig blocks would land in one
*  message and the provider 400s ("multiple signatures detected in assistant
*  message content"). Keeps only the LAST signature-bearing thinking block
*  (the continuation's own reasoning — earlier thinking is stale), moved to
*  the front (canonical Anthropic content order). */
function dedupeSignatures(content) {
	if (!Array.isArray(content)) return content;
	let lastThinking = -1;
	for (let i = 0; i < content.length; i++) {
		const b = content[i];
		if (b && typeof b === "object" && b.type === "thinking" && typeof b.signature === "string") lastThinking = i;
	}
	if (lastThinking < 0) return content;
	const kept = [];
	for (let i = 0; i < content.length; i++) {
		const b = content[i];
		if (i !== lastThinking && b && typeof b === "object" && b.type === "thinking" && typeof b.signature === "string") continue;
		kept.push(b);
	}
	const idx = kept.indexOf(content[lastThinking]);
	if (idx > 0) {
		const survivor = kept.splice(idx, 1)[0];
		kept.unshift(survivor);
	}
	return kept;
}
/** Hermes `_sanitize_replay_block` parity — whitelist (not blacklist) per
*  block type. Streaming-fragment residue (an `AIMessageChunk` accumulator
*  that never closed) and stale checkpoints often carry blocks with an
*  UNRECOGNISED type or a recognised type with output-only fields that
*  the input schema rejects (`400 messages[N].content[M].type`). The
*  filter drops any block that isn't in the input-schema whitelist and
*  rebuilds the recognised ones with only the fields the schema allows.
*  Returns `null` to signal "drop this block". */
const VALID_TYPES = /* @__PURE__ */ new Set([
	"text",
	"input_text",
	"output_text",
	"tool_use",
	"tool_result",
	"image",
	"image_url",
	"video",
	"video_url",
	"thinking",
	"redacted_thinking"
]);
function sanitizeContentBlock(b) {
	if (!b || typeof b !== "object") return null;
	const t = typeof b.type === "string" ? b.type : "";
	if (!t || !VALID_TYPES.has(t)) return null;
	if (t === "input_text" || t === "output_text") return {
		type: "text",
		text: typeof b.text === "string" ? b.text : ""
	};
	if (t === "text") {
		const out = {
			type: "text",
			text: typeof b.text === "string" ? b.text : ""
		};
		if (Array.isArray(b.citations) && b.citations.length > 0) out.citations = b.citations;
		if (b.cache_control && typeof b.cache_control === "object") out.cache_control = b.cache_control;
		return out;
	}
	if (t === "tool_use") {
		if (!b.id || !b.name) return null;
		const out = {
			type: "tool_use",
			id: String(b.id),
			name: String(b.name),
			input: b.input ?? {}
		};
		if (b.cache_control && typeof b.cache_control === "object") out.cache_control = b.cache_control;
		return out;
	}
	if (t === "tool_result") {
		if (!b.tool_use_id) return null;
		const out = {
			type: "tool_result",
			tool_use_id: String(b.tool_use_id),
			content: b.content ?? ""
		};
		if (b.is_error === true) out.is_error = true;
		if (b.cache_control && typeof b.cache_control === "object") out.cache_control = b.cache_control;
		return out;
	}
	if (t === "image") {
		if (!b.source || typeof b.source !== "object") return null;
		return {
			type: "image",
			source: b.source
		};
	}
	if (t === "image_url") {
		if (!b.image_url || typeof b.image_url !== "object" || typeof b.image_url.url !== "string" || !b.image_url.url) return null;
		const out = {
			type: "image_url",
			image_url: { url: b.image_url.url }
		};
		if (b.cache_control && typeof b.cache_control === "object") out.cache_control = b.cache_control;
		return out;
	}
	if (t === "video") {
		if (!b.source || typeof b.source !== "object") return null;
		return {
			type: "video",
			source: b.source
		};
	}
	if (t === "video_url") {
		if (!b.video_url || typeof b.video_url !== "object" || typeof b.video_url.url !== "string" || !b.video_url.url) return null;
		const out = {
			type: "video_url",
			video_url: { url: b.video_url.url }
		};
		if (b.cache_control && typeof b.cache_control === "object") out.cache_control = b.cache_control;
		return out;
	}
	if (t === "thinking") {
		const out = {
			type: "thinking",
			thinking: typeof b.thinking === "string" ? b.thinking : ""
		};
		if (typeof b.signature === "string") out.signature = b.signature;
		return out;
	}
	if (t === "redacted_thinking") {
		if (typeof b.data !== "string") return null;
		return {
			type: "redacted_thinking",
			data: b.data
		};
	}
	return null;
}
/** Hermes `anthropic_adapter.py:_sanitize_replay_block` port — drop every
*  content block whose `type` isn't part of the input-schema whitelist AND
*  rebuild the surviving ones with only allowed fields. Replaces the old
*  typeless-only filter: cases like "type is present but the value isn't
*  recognised" or "type is recognised but a sibling output-only field is
*  attached" all reject with `400 messages[N].content[M].type` against
*  MiniMax / Anthropic / OpenAI-compatible providers. */
function sanitizeContentBlocks(messages) {
	return messages.map((m) => {
		if (!Array.isArray(m?.content)) return m;
		const kept = [];
		let changed = false;
		for (const block of m.content) {
			const sanitized = sanitizeContentBlock(block);
			if (sanitized === null) {
				changed = true;
				continue;
			}
			if (sanitized !== block) changed = true;
			kept.push(sanitized);
		}
		if (!changed) return m;
		if (kept.length === 0) {
			const c = cloneMessage(m);
			c.content = [{
				type: "text",
				text: ""
			}];
			return c;
		}
		const c = cloneMessage(m);
		c.content = kept;
		return c;
	});
}
//#endregion
export { filterValidMessages, repairMessageSequence, sanitizeContentBlocks, stripDanglingToolCallTail };
