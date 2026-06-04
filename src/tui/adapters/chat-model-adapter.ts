import type { ChatModelAdapter, ChatModelRunResult } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";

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

      if (!trimmed) {
        yield { status: { type: "complete", reason: "stop" } };
        return;
      }

      if (trimmed.startsWith("/") && options.onCommand) {
        const { handled, result } = await options.onCommand(trimmed);
        if (handled) {
          yield { content: result != null ? [{ type: "text", text: result }] : [], status: { type: "complete", reason: "stop" } };
          return;
        }
      }

      const generator = await invoke(trimmed, { sessionId: options.sessionId, streaming: true });

      // Accumulate all ReAct steps into one message: think₁ → tool₁ → result₁ → think₂ → tool₂ → result₂ → answer
      const parts: any[] = [];
      let pendingText = "";
      let lastYieldTime = 0;

      function flushPendingText() {
        if (pendingText) {
          parts.push({ type: "text", text: pendingText });
          pendingText = "";
        }
      }

      for await (const token of generator) {
        if (abortSignal.aborted) break;

        if (typeof token === "string") {
          flushPendingText();
          parts.push({ type: "text", text: token });
        } else if ((token as any).type === "token") {
          pendingText += (token as any).content || "";
        } else if ((token as any).type === "thinking") {
          flushPendingText();
          parts.push({ type: "reasoning", text: (token as any).content || "" });
        } else if ((token as any).type === "tool_start") {
          flushPendingText();
          parts.push({
            type: "tool-call",
            toolCallId: crypto.randomUUID(),
            toolName: (token as any).name || "",
            args: (token as any).input || {},
            argsText: typeof (token as any).input === "string" ? (token as any).input : JSON.stringify((token as any).input || {}),
          });
        } else if ((token as any).type === "tool_end") {
          flushPendingText();
          const name = (token as any).name || "";
          const output = (token as any).output;
          const result = typeof output === "string" ? output : String(output ?? "");
          for (let k = parts.length - 1; k >= 0; k--) {
            if (parts[k].type === "tool-call" && parts[k].toolName === name && parts[k].result === undefined) {
              parts[k].result = result;
              break;
            }
          }
          parts.push({
            type: "text",
            text: `\`\`\`\n${result.slice(0, 500)}${result.length > 500 ? "\n..." : ""}\n\`\`\``,
          });
        }

        const now = Date.now();
        if (now - lastYieldTime >= 80) {
          lastYieldTime = now;
          yield { content: [...parts] } as any;
        }
      }

      flushPendingText();
      yield { content: parts, status: { type: "complete", reason: "stop" } as const } as any;
    },
  };
}
