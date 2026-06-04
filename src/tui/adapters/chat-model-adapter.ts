import type { ChatModelAdapter } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";
import type { InterruptResolve } from "@/tui/components/interrupt.js";

export interface ChatModelAdapterOptions {
  sessionId: string;
  onCommand?: (text: string) => Promise<{ handled: boolean; result?: string }>;
  /** Called when the agent stream hits an interactive tool. Returns a Promise
   *  that resolves with the user's choice. The adapter stays in the same run()
   *  call while waiting — single message, no conversation split. */
  onInterrupt?: () => Promise<InterruptResolve>;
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

      yield* streamAgent(trimmed, options.sessionId, abortSignal, options.onInterrupt);
    },
  };
}

/** Streams the agent — on interrupt, awaits user choice within the same run. */
async function* streamAgent(
  message: string,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: () => Promise<InterruptResolve>,
): AsyncGenerator<any, void> {
  const parts: any[] = [];
  let pendingText = "";
  let lastYieldTime = 0;

  function flush() {
    if (pendingText) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
  }

  const generator = await invoke(message, { sessionId, streaming: true });

  for await (const token of generator) {
    if (abortSignal.aborted) break;

    // Interrupt: agent paused. Yield current parts, await user choice, then resume.
    if ((token as any).type === "interrupt") {
      flush();
      yield { content: [...parts] } as any;

      if (!onInterrupt) return;
      const choice = await onInterrupt();

      // Resume the agent
      const resumeArgs: any = { sessionId, streaming: true, resume: {} };
      if (choice.type === "ask_user") {
        resumeArgs.resume = choice.value.custom
          ? { custom: choice.value.custom }
          : { selected: choice.value.selected };
      } else {
        resumeArgs.resume = choice.value;
      }
      const resumeGen = await invoke("", resumeArgs);

      // Stream resume content into the SAME parts array → single message
      for await (const rt of resumeGen) {
        if (abortSignal.aborted) break;
        if (typeof rt === "string") {
          flush(); parts.push({ type: "text", text: rt });
        } else if ((rt as any).type === "token") {
          pendingText += (rt as any).content || "";
        } else if ((rt as any).type === "thinking") {
          flush(); parts.push({ type: "reasoning", text: (rt as any).content || "" });
        } else if ((rt as any).type === "tool_end") {
          flush();
          const name = (rt as any).name || "";
          const output = (rt as any).output;
          const result = typeof output === "string" ? output : String(output ?? "");
          for (let k = parts.length - 1; k >= 0; k--) {
            if (parts[k].type === "tool-call" && parts[k].toolName === name && parts[k].result === undefined) {
              parts[k].result = result; break;
            }
          }
        }
        const now = Date.now();
        if (now - lastYieldTime >= 80) { lastYieldTime = now; yield { content: [...parts] } as any; }
      }

      flush();
      yield { content: parts, status: { type: "complete", reason: "stop" } as const } as any;
      return;
    }

    if (typeof token === "string") {
      flush(); parts.push({ type: "text", text: token });
    } else if ((token as any).type === "token") {
      pendingText += (token as any).content || "";
    } else if ((token as any).type === "thinking") {
      flush(); parts.push({ type: "reasoning", text: (token as any).content || "" });
    } else if ((token as any).type === "tool_start") {
      flush();
      const rawInput: any = (token as any).input;
      const parsed: any = typeof rawInput === "string"
        ? (() => { try { return JSON.parse(rawInput); } catch { return {}; } })()
        : (rawInput || {});
      parts.push({
        type: "tool-call",
        toolCallId: crypto.randomUUID(),
        toolName: (token as any).name || "",
        args: parsed,
        argsText: typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput || {}),
      });
    } else if ((token as any).type === "tool_end") {
      flush();
      const name = (token as any).name || "";
      const output = (token as any).output;
      const result = typeof output === "string" ? output : String(output ?? "");
      for (let k = parts.length - 1; k >= 0; k--) {
        if (parts[k].type === "tool-call" && parts[k].toolName === name && parts[k].result === undefined) {
          parts[k].result = result; break;
        }
      }
    }

    const now = Date.now();
    if (now - lastYieldTime >= 80) { lastYieldTime = now; yield { content: [...parts] } as any; }
  }

  flush();
  yield { content: parts, status: { type: "complete", reason: "stop" } as const } as any;
}
