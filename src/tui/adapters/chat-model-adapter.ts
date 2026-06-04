import type { ChatModelAdapter } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";
import type { InterruptResolve } from "@/tui/components/interrupt.js";

export interface ChatModelAdapterOptions {
  sessionId: string;
  onCommand?: (text: string) => Promise<{ handled: boolean; result?: string }>;
  onInterrupt?: () => Promise<InterruptResolve>;
}

export function createChatModelAdapter(options: ChatModelAdapterOptions): ChatModelAdapter {
  return {
    async *run({ messages, abortSignal }) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const text = lastUserMsg?.content.find(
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
      yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
    },
  };
}

/** Shared token handler — eliminates code duplication between normal and resume streams. */
function createTokenHandler(parts: any[]) {
  const timers = new Map<string, number>();
  let pendingText = "";

  function flush() {
    if (pendingText) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
  }

  function addToolCall(name: string, input: any) {
    flush();
    const raw = input;
    const parsed = typeof raw === "string"
      ? (() => { try { return JSON.parse(raw); } catch { return {}; } })()
      : (raw || {});
    const tcId = crypto.randomUUID();
    timers.set(tcId, Date.now());
    parts.push({
      type: "tool-call", toolCallId: tcId, toolName: name || "",
      args: parsed,
      argsText: typeof raw === "string" ? raw : JSON.stringify(raw || {}),
    });
  }

  function addToolEnd(name: string, output: any) {
    flush();
    const result = typeof output === "string" ? output : String(output ?? "");
    for (let k = parts.length - 1; k >= 0; k--) {
      const p = parts[k];
      if (p.type === "tool-call" && p.toolName === name && p.result === undefined) {
        p.result = result;
        const start = timers.get(p.toolCallId);
        if (start !== undefined) {
          const elapsed = Date.now() - start;
          p._timing = elapsed < 1000 ? `${elapsed}ms` : `${(elapsed / 1000).toFixed(1)}s`;
          timers.delete(p.toolCallId);
        }
        break;
      }
    }
  }

  function handle(t: any) {
    if (typeof t === "string") {
      flush(); parts.push({ type: "text", text: t });
    } else if (t.type === "token") {
      pendingText += t.content || "";
    } else if (t.type === "thinking") {
      flush(); parts.push({ type: "reasoning", text: t.content || "" });
    } else if (t.type === "tool_start") {
      addToolCall(t.name, t.input);
    } else if (t.type === "tool_end") {
      addToolEnd(t.name, t.output);
    }
  }

  return { handle, flush };
}

async function* streamAgent(
  generator: AsyncGenerator<any>,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: () => Promise<InterruptResolve>,
): AsyncGenerator<any, void> {
  const parts: any[] = [];
  let lastYieldTime = 0;
  const { handle, flush } = createTokenHandler(parts);

  for await (const token of generator) {
    if (abortSignal.aborted) break;

    if ((token as any).type === "interrupt") {
      flush();
      yield { content: [...parts] } as any;

      if (!onInterrupt) return;
      const choice = await onInterrupt();

      const resumeArgs: any = { sessionId, streaming: true, resume: {} };
      resumeArgs.resume = choice.type === "ask_user"
        ? (choice.value.custom ? { custom: choice.value.custom } : { selected: choice.value.selected })
        : choice.value;

      const resumeGen = await invoke("", resumeArgs);
      for await (const rt of resumeGen) {
        if (abortSignal.aborted) break;
        handle(rt as any);
        if (Date.now() - lastYieldTime >= 80) { lastYieldTime = Date.now(); yield { content: [...parts] } as any; }
      }

      flush();
      yield { content: parts, status: { type: "complete", reason: "stop" } as const } as any;
      return;
    }

    handle(token as any);
    if (Date.now() - lastYieldTime >= 80) { lastYieldTime = Date.now(); yield { content: [...parts] } as any; }
  }

  flush();
  yield { content: parts, status: { type: "complete", reason: "stop" } as const } as any;
}
