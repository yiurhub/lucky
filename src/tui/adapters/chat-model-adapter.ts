import type { ChatModelAdapter, ChatModelRunResult } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";
import { appendFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

function saveHistory(sessionId: string, text: string) {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return;
  try {
    const dir = join(getLuckyDir(), "sessions", sessionId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "history.jsonl"), JSON.stringify({ input: trimmed, timestamp: Date.now() }) + "\n");
  } catch {}
}

export interface ChatModelAdapterOptions {
  sessionId: string;
  onCommand?: (text: string) => Promise<{ handled: boolean; result?: string }>;
}

export function createChatModelAdapter(options: ChatModelAdapterOptions): ChatModelAdapter {
  return {
    async *run({ messages, abortSignal }) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const text =
        lastUserMsg?.content.find(
          (p): p is { type: "text"; text: string } => p.type === "text",
        )?.text ?? "";
      const trimmed = text.trim();

      // Persist user input to history
      saveHistory(options.sessionId, trimmed);

      if (!trimmed) {
        yield { status: { type: "complete", reason: "stop" } };
        return;
      }

      // Handle /-commands
      if (trimmed.startsWith("/") && options.onCommand) {
        const { handled, result } = await options.onCommand(trimmed);
        if (handled) {
          if (result != null) {
            yield { content: [{ type: "text", text: result }], status: { type: "complete", reason: "stop" } };
          } else {
            yield { status: { type: "complete", reason: "stop" } };
          }
          return;
        }
      }

      // Streaming LLM call
      const generator = await invoke(trimmed, { sessionId: options.sessionId, streaming: true });

      let fullText = "";
      let fullThinking = "";
      const toolCalls: any[] = [];
      let lastYieldTime = 0;

      for await (const token of generator) {
        if (abortSignal.aborted) break;

        if (typeof token === "string") {
          fullText += token;
        } else if ((token as any).type === "thinking") {
          fullThinking += (token as any).content || "";
        } else if ((token as any).type === "tool_start") {
          toolCalls.push({
            toolCallId: crypto.randomUUID(),
            toolName: (token as any).name || "",
            args: (token as any).input || {},
            argsText: typeof (token as any).input === "string" ? (token as any).input : JSON.stringify((token as any).input || {}),
          });
        } else if ((token as any).type === "tool_end") {
          const name = (token as any).name || "";
          const output = (token as any).output;
          const tc = ([...toolCalls] as any[]).reverse().find(
            (t: any) => t.toolName === name && t.result === undefined,
          );
          if (tc) tc.result = typeof output === "string" ? output : String(output ?? "");
        }

        const now = Date.now();
        if (now - lastYieldTime >= 80) {
          lastYieldTime = now;
          yield buildResult(fullText, fullThinking, toolCalls);
        }
      }

      yield buildResult(fullText, fullThinking, toolCalls, { type: "complete", reason: "stop" });
    },
  };
}

function buildResult(
  text: string,
  thinking: string,
  toolCalls: any[],
  status?: ChatModelRunResult["status"],
): ChatModelRunResult {
  const content: any[] = [];
  if (thinking) content.push({ type: "reasoning", text: thinking });
  for (const tc of toolCalls) {
    const part: any = { type: "tool-call", toolCallId: tc.toolCallId, toolName: tc.toolName, args: tc.args, argsText: tc.argsText };
    if (tc.result !== undefined) part.result = tc.result;
    content.push(part);
  }
  if (text) content.push({ type: "text", text });
  return { content, ...(status ? { status } : {}) };
}
