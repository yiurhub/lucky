import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
//#region src/agents/graph/types.ts
/** Resolve a message's role from either LangChain's _getType() or the
*  lc-serialised shape (lc=1 / type="constructor" / id=["...","XMessage"]). */
function getMsgType(m) {
	const type = m._getType?.();
	if (type) return type;
	if (m.lc === 1 && m.type === "constructor" && Array.isArray(m.id)) {
		const cls = m.id[m.id.length - 1];
		if (cls === "SystemMessage") return "system";
		if (cls === "HumanMessage") return "human";
		if (cls === "AIMessage" || cls === "AIMessageChunk") return "ai";
		if (cls === "ToolMessage") return "tool";
	}
}
function rebuildMessage(m) {
	const type = getMsgType(m);
	if (m._getType?.()) return m;
	if (!type || !m.kwargs && !m.content && !m.lc) return null;
	const k = m.kwargs ?? {};
	const content = k.content ?? m.content ?? "";
	const msgId = k.id;
	const additional = k.additional_kwargs ?? m.additional_kwargs ?? {};
	const metadata = k.response_metadata ?? m.response_metadata ?? {};
	switch (type) {
		case "system": return new SystemMessage({
			content,
			additional_kwargs: additional,
			response_metadata: metadata,
			id: msgId
		});
		case "human": return new HumanMessage({
			content,
			additional_kwargs: additional,
			response_metadata: metadata,
			id: msgId
		});
		case "ai": return new AIMessage({
			content,
			additional_kwargs: additional,
			response_metadata: metadata,
			id: msgId,
			tool_calls: k.tool_calls ?? m.tool_calls,
			usage_metadata: k.usage_metadata ?? m.usage_metadata
		});
		case "tool": return new ToolMessage({
			content,
			additional_kwargs: additional,
			response_metadata: metadata,
			id: msgId,
			tool_call_id: k.tool_call_id ?? m.tool_call_id ?? ""
		});
		default: return null;
	}
}
function extractText(content) {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.filter((b) => b.type === "text").map((b) => b.text).join("");
	return String(content || "");
}
//#endregion
export { extractText, getMsgType, rebuildMessage };
