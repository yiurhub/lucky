import { getMsgType, stripCompactionMarkers } from "@/agents/graph/index.js";
import type { ThreadMessageLike } from "@/tui/stubs/aui-react-ink.js";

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
      const id = (m as any).id ?? (m as any).kwargs?.id;
      const ak = (m as any).additional_kwargs ?? (m as any).kwargs?.additional_kwargs ?? {};
      // The compaction summary rides as a stable-id HumanMessage for the LLM,
      // but the UI must not render it as a plain user turn. Map it to an
      // assistant message flagged metadata.custom.compaction so MessageLine
      // draws a banner. The clean text + counts are stamped on additional_kwargs
      // at compaction time; fall back to stripping the wrapper for old checkpoints.
      if (id === "__compaction_summary__" || ak.kind === "compaction_summary") {
        const summary = typeof ak.summary === "string"
          ? ak.summary
          : stripCompactionMarkers(textOf(getContent(m)));
        const compaction: Record<string, unknown> = { summary: summary || "Conversation compacted." };
        if (typeof ak.before === "number") compaction.before = ak.before;
        if (typeof ak.after === "number") compaction.after = ak.after;
        if (typeof ak.summarized === "number") compaction.summarized = ak.summarized;
        out.push({
          role: "assistant",
          content: [{ type: "text", text: compaction.summary as string }],
          metadata: { custom: { compaction } },
        });
        continue;
      }
      // Fast-resume re-attachments (`__compaction_resume__`, added after a
      // compaction) ride as a HumanMessage carrying raw `--- path ---\n
      // content` blocks — map them to CC attachment rows ("Read <path> (N
      // lines)" each, plus the "Plan file referenced (…)" line) instead of
      // rendering the dump as a user turn.
      if (id === "__compaction_resume__" || ak.kind === "compaction_resume") {
        const raw = String(getContent(m));
        const files: Array<{ path: string; lines: number }> = [];
        const re = /^--- (.+) ---$/gm;
        let match: RegExpExecArray | null;
        while ((match = re.exec(raw)) !== null) {
          const path = match[1] as string;
          const rest = raw.slice(match.index + match[0].length);
          const end = rest.search(/^--- .+ ---$/m);
          const content = end === -1 ? rest : rest.slice(0, end);
          files.push({ path, lines: content.split("\n").filter((l) => l.trim().length > 0).length });
        }
        const planPath = typeof ak.planPath === "string" ? ak.planPath : undefined;
        out.push({
          role: "assistant",
          content: [],
          metadata: { custom: { compactionResume: { files, planPath } } },
        });
        continue;
      }
      out.push({ role: "user", content: [{ type: "text", text: textOf(getContent(m)) }] });
    } else if (type === "system") {
      // CC parity: surface the system prompt (persona + knowledge + skills) as
      // a collapsible system-prompt banner in the chat thread. Without this
      // branch langchain-bridge silently dropped system rows, so the user
      // couldn't see WHAT context the agent is actually running with — only
      // the post-prompt conversation. The stable id "__system_prompt__" is
      // set in runMessage so applyMessagesReducer replaces it in place.
      const text = textOf(getContent(m));
      out.push({
        role: "user",
        content: [{ type: "text", text: text.slice(0, 280) + (text.length > 280 ? "…" : "") }],
        metadata: { custom: { systemPrompt: true, length: text.length, id: (m as any).id, preview: text } },
      });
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
