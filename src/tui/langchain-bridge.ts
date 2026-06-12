import { getMsgType } from "@/agents/nodes.js";
import type { ThreadMessageLike } from "@assistant-ui/react-ink";

export function textOf(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(c || "");
}

export function extractReasoning(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((b: any) => b.thinking || b.type === "reasoning")
    .map((b: any) => b.thinking || b.text || "")
    .join("\n");
}

/** Convert LangChain messages → ThreadMessageLike. Groups consecutive AI+Tool sequences
 *  into a single assistant message per round (user question → all ReAct steps → final answer). */
export function langChainToThreadLike(raw: any[]): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    const type = getMsgType(m);
    if (!type) continue;

    const getContent = (msg: any) => msg._getType ? msg.content : (msg?.kwargs?.content ?? msg.content ?? "");
    const getToolCalls = (msg: any) => msg._getType ? (msg.tool_calls || []) : (msg?.kwargs?.tool_calls ?? msg.tool_calls ?? []);

    if (type === "human") {
      out.push({ role: "user", content: [{ type: "text", text: textOf(getContent(m)) }] });
    } else if (type === "ai") {
      // Collect consecutive AI+Tool messages. Break when adjacent AI messages
      // come from different source sessions (prevents merging cron/task results).
      const sourceId = (m as any).kwargs?.response_metadata?.sourceSessionId
        ?? (m as any).response_metadata?.sourceSessionId;
      const parts: any[] = [];
      let start = i;
      while (start < raw.length) {
        const st = getMsgType(raw[start]);
        if (st !== "ai" && st !== "tool") break;

        if (st === "ai") {
          // Don't merge AI messages from different source sessions
          if (start > i) {
            const nextSourceId = (raw[start] as any).kwargs?.response_metadata?.sourceSessionId
              ?? (raw[start] as any).response_metadata?.sourceSessionId;
            if (nextSourceId !== sourceId) break;
          }

          const aiContent = getContent(raw[start]);
          const reasoning = extractReasoning(aiContent);
          if (reasoning) parts.push({ type: "reasoning", text: reasoning });

          const tcs = getToolCalls(raw[start]).map((tc: any) => ({
            type: "tool-call" as const,
            toolCallId: tc.id || crypto.randomUUID(),
            toolName: tc.name,
            args: tc.args || {},
            argsText: typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args || {}),
          }));

          // Look ahead for ToolMessages matching these tool calls
          let k = start + 1;
          while (k < raw.length && getMsgType(raw[k]) === "tool") {
            const tc = textOf(getContent(raw[k]));
            const idx = Math.min(k - start - 1, tcs.length - 1);
            if (idx >= 0) (tcs[idx] as any).result = tc;
            k++;
          }
          for (const tc of tcs) {
            const part: any = { type: "tool-call", toolCallId: tc.toolCallId, toolName: tc.toolName, args: tc.args, argsText: tc.argsText };
            if (tc.result !== undefined) part.result = tc.result;
            parts.push(part);
          }

          // Skip tool messages that were already consumed
          while (start + 1 < raw.length && getMsgType(raw[start + 1]) === "tool") start++;

          const txt = textOf(aiContent);
          if (txt) parts.push({ type: "text", text: txt });
        }
        start++;
      }
      out.push({ role: "assistant", content: parts, status: { type: "complete", reason: "stop" } as const });
      i = start - 1;
    }
  }
  return out;
}
