import { isMediaBlock, pickData } from "./blobs.mjs";
import { estimateTokens } from "./types.mjs";
import { init_fts, messageArchiveId } from "../../agents/checkpoint/fts.mjs";
import { getMsgType } from "../../agents/graph/types.mjs";
import "../../agents/graph/index.mjs";
//#region src/services/session/normalize.ts
init_fts();
/** Pull a tool call's arguments out of either shape LangChain persists: the
*  parsed `args` object on `AIMessage.tool_calls`, or the raw OpenAI
*  `function.arguments` JSON string under `additional_kwargs`. */
function extractToolArgs(tc) {
	if (!tc) return void 0;
	if (tc.args !== void 0) return tc.args;
	const fn = tc.function;
	if (typeof fn?.arguments === "string") try {
		return JSON.parse(fn.arguments);
	} catch {
		return fn.arguments;
	}
	return fn?.arguments;
}
/** Index assistant `tool_calls[i].id → { name, args }` so subsequent
*  ToolMessages can resolve both their tool name and the args the caller
*  passed via `tool_call_id` after the checkpoint round-trip. */
function buildToolCallIndex(messages) {
	const idx = /* @__PURE__ */ new Map();
	if (!Array.isArray(messages)) return idx;
	for (const raw of messages) {
		const m = raw;
		if (getMsgType(m) !== "ai") continue;
		const tcs = m.tool_calls ?? m.additional_kwargs?.tool_calls ?? m.kwargs?.tool_calls ?? [];
		for (const tc of tcs) {
			const name = tc?.name ?? tc?.function?.name;
			if (tc?.id && name) idx.set(tc.id, {
				name,
				args: extractToolArgs(tc)
			});
		}
	}
	return idx;
}
/** Message id — the archive's canonical key (`messageArchiveId`), the SAME
*  derivation `syncCheckpoint` uses for the `messages` table's message_id
*  column, so a /history row's id always matches what delete/replace/truncate
*  key off. Explicit message id wins (backend-generated uuid on human/ai rows);
*  tool rows fall back to `tool:<tool_call_id>`; anything else gets a stable
*  content-derived `auto:` id. Undefined only for messages the archive never
*  stores (no id, no createdAt, empty content) — syncCheckpoint skips those. */
function extractMessageId(m) {
	const canonical = messageArchiveId(m);
	return typeof canonical === "string" && canonical.length > 0 ? canonical : void 0;
}
/** Map a single LangChain BaseMessage to the renderer-facing SessionMessage shape. */
function normalizeMessage(raw, fallbackTs, toolCallIndex, opts) {
	const m = raw;
	const role = normaliseRole(getMsgType(m));
	const rawContent = m.content ?? m.kwargs?.content ?? m.lc_kwargs?.content;
	const content = extractContent(rawContent);
	const attachments = opts?.extractMedia ? extractAttachments(rawContent) : void 0;
	const reasoning = role === "assistant" ? extractReasoning(rawContent) : void 0;
	const tcId = m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.kwargs?.tool_call_id;
	const tcEntry = tcId ? toolCallIndex.get(tcId) : void 0;
	const toolName = m.name ?? m.kwargs?.name ?? m.lc_kwargs?.name ?? m.tool_calls?.[0]?.name ?? m.additional_kwargs?.tool_calls?.[0]?.name ?? (m.kwargs?.additional_kwargs?.tool_calls?.[0])?.name ?? tcEntry?.name;
	const toolArgs = role === "tool" ? tcEntry?.args ?? extractToolArgs(m.tool_calls?.[0] ?? m.additional_kwargs?.tool_calls?.[0]) : void 0;
	const usage = extractUsage(raw);
	const ak = m.additional_kwargs ?? m.kwargs?.additional_kwargs ?? {};
	const explicitTs = ak.createdAt;
	const createdAt = typeof explicitTs === "number" && explicitTs > 0 ? explicitTs : raw?.createdAt ?? fallbackTs;
	const rawKind = ak.kind;
	const kind = rawKind === "compaction_summary" || rawKind === "agent_notification" ? rawKind : void 0;
	const before = ak.before;
	const after = ak.after;
	return {
		id: extractMessageId(m),
		role,
		content,
		toolName: role === "tool" ? toolName : void 0,
		toolArgs: role === "tool" ? toolArgs : void 0,
		tokenCount: estimateTokens(content),
		createdAt,
		...kind ? { kind } : {},
		...typeof before === "number" ? { before } : {},
		...typeof after === "number" ? { after } : {},
		...reasoning ? { reasoning } : {},
		...attachments && attachments.length > 0 ? { attachments } : {},
		...usage.usageTokens !== void 0 ? { usageTokens: usage.usageTokens } : {},
		...usage.outputTokens !== void 0 ? { outputTokens: usage.outputTokens } : {},
		...usage.inputTokens !== void 0 ? { inputTokens: usage.inputTokens } : {},
		...usage.cacheRead !== void 0 ? { cacheRead: usage.cacheRead } : {},
		...usage.cacheWrite !== void 0 ? { cacheWrite: usage.cacheWrite } : {},
		...usage.reasoning !== void 0 ? { reasoningTokens: usage.reasoning } : {},
		...usage.modelName ? { modelName: usage.modelName } : {}
	};
}
function buildToolCallIndexPublic(messages) {
	return buildToolCallIndex(messages);
}
/** Pull real token usage + cache fields from `usage_metadata` and model name from `response_metadata`. Returns only
*  fields actually present so callers can fall back to the length-based estimate.
*  Latest assistant's inputTokens IS the current context size at rest. */
function extractUsage(raw) {
	const r = raw;
	const um = r.usage_metadata ?? r.kwargs?.usage_metadata;
	const rm = r.response_metadata ?? r.kwargs?.response_metadata;
	if (!um) return {};
	const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
	const inputTokens = um.input_tokens ?? (typeof um.total_tokens === "number" && typeof um.output_tokens === "number" ? um.total_tokens - um.output_tokens : void 0);
	const modelName = rm?.model_name;
	const details = um.output_token_details ?? {};
	const reasoning = typeof details.reasoning_tokens === "number" ? details.reasoning_tokens : typeof details.reasoning === "number" ? details.reasoning : void 0;
	return {
		...total > 0 ? { usageTokens: total } : {},
		...um.output_tokens !== void 0 ? { outputTokens: um.output_tokens } : {},
		...typeof inputTokens === "number" ? { inputTokens } : {},
		...um.input_token_details?.cache_read ? { cacheRead: um.input_token_details.cache_read } : {},
		...um.input_token_details?.cache_creation ? { cacheWrite: um.input_token_details.cache_creation } : {},
		...reasoning !== void 0 ? { reasoning } : {},
		...modelName ? { modelName } : {}
	};
}
function normaliseRole(t) {
	switch (t) {
		case "human":
		case "user": return "user";
		case "ai":
		case "assistant": return "assistant";
		case "tool": return "tool";
		default: return "system";
	}
}
/** BaseMessage.content is `string | Array<{ type, text?, ... }>`. */
function extractContent(c) {
	if (typeof c === "string") return c;
	if (Array.isArray(c)) return c.map((part) => {
		if (typeof part === "string") return part;
		const p = part;
		return p.type === "text" ? p.text ?? "" : "";
	}).join("");
	return "";
}
/** Pull reasoning text out of a content array. Anthropic ships it as content
*  blocks with `{type: "thinking", text: ...}` (or `{type: "thinking", thinking: ...}`
*  depending on the LangChain version); OpenAI-compatible providers (minimax /
*  o-series / deepseek-r1) stream it through `additional_kwargs.reasoning_content`
*  — that path is handled in the LLM emission layer (agents/index.ts) and is
*  not re-derivable from the archived message shape, so this walker only covers
*  the block-form reasoning. The walker tolerates both spellings so a future
*  LangChain upgrade doesn't strand archived reasoning. */
function extractReasoning(c) {
	if (!Array.isArray(c)) return "";
	let out = "";
	for (const part of c) {
		if (typeof part === "string") continue;
		const p = part;
		if (p.type !== "thinking") continue;
		out += typeof p.text === "string" ? p.text : typeof p.thinking === "string" ? p.thinking : "";
	}
	return out;
}
/** File extension for a mime type, for synthesising attachment filenames on
*  messages that lost their original name in storage. */
function mimeExt(mime) {
	const base = (mime ?? "").split(";")[0].trim().toLowerCase();
	if (base === "image/png") return ".png";
	if (base === "image/jpeg" || base === "image/jpg") return ".jpg";
	if (base === "image/gif") return ".gif";
	if (base === "image/webp") return ".webp";
	if (base === "image/svg+xml") return ".svg";
	return base.startsWith("image/") ? ".bin" : "";
}
/** Pull image/media blocks out of (already-inflated) multimodal content into
*  the attachment shape the renderer renders. Reuses blobs' block walkers so
*  every provider shape (OpenAI image_url, Anthropic source, …) is covered. */
function extractAttachments(c) {
	if (!Array.isArray(c)) return [];
	const out = [];
	c.forEach((block, i) => {
		if (!isMediaBlock(block)) return;
		const field = pickData(block);
		if (!field) return;
		const dataUrl = field.inflateAs === "dataUrl" ? field.value : `data:${field.mime ?? "image/png"};base64,${field.value}`;
		out.push({
			id: `att-${i}`,
			name: `image-${i + 1}${mimeExt(field.mime)}`,
			kind: "image",
			dataUrl,
			size: dataUrl.length
		});
	});
	return out;
}
//#endregion
export { buildToolCallIndexPublic, normalizeMessage };
