import type { ChatModelAdapter } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";
import type { InterruptResolve, InterruptData } from "@/tui/components/InterruptProvider.js";
import { setInterruptDataGlobal } from "@/tui/components/InterruptProvider.js";

export interface ChatModelAdapterOptions {
  sessionId: string;
  onCommand?: (text: string) => Promise<{ handled: boolean; result?: string; prompt?: string }>;
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>;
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
        const { handled, result, prompt } = await options.onCommand(trimmed);
        if (handled) {
          if (prompt != null) {
            // Plugin slash command: the body IS the user prompt — run the
            // agent on it instead of echoing an assistant message.
            const generator = await invoke(prompt, { sessionId: options.sessionId, streaming: true });
            yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
            return;
          }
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
  const emittedToolIds = new Set<string>(); // deduplicate tool_start across chunks
  let pendingText = "";
  let pendingThinking = "";

  function flush() {
    if (pendingText) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
    if (pendingThinking) { parts.push({ type: "reasoning", text: pendingThinking }); pendingThinking = ""; }
  }

  function addToolCall(name: string, input: any, toolCallId?: string, argsText?: string) {
    flush();
    const tcId = toolCallId || crypto.randomUUID();
    // Deduplicate: if we already emitted this tool call, don't add another
    if (emittedToolIds.has(tcId)) return;
    emittedToolIds.add(tcId);

    const parsed = typeof input === "object" && input !== null ? input
      : typeof input === "string"
        ? (() => { try { return JSON.parse(input); } catch { return {}; } })()
        : {};
    timers.set(tcId, Date.now());
    parts.push({
      type: "tool-call", toolCallId: tcId, toolName: name || "",
      args: parsed,
      argsText: argsText ?? (typeof input === "string" ? input : JSON.stringify(input ?? {})),
    });
  }

  function addToolEnd(name: string, output: any, toolCallId?: string) {
    flush();
    const result = typeof output === "string" ? output : String(output ?? "");
    // Match by toolCallId first (exact), fall back to name (last unresolved)
    for (let k = parts.length - 1; k >= 0; k--) {
      const p = parts[k];
      if (p.type !== "tool-call" || p.result !== undefined) continue;
      if (toolCallId && p.toolCallId === toolCallId) {
        p.result = result;
        const start = timers.get(p.toolCallId);
        if (start !== undefined) {
          const elapsed = Date.now() - start;
          p._timing = elapsed < 1000 ? `${elapsed}ms` : `${(elapsed / 1000).toFixed(1)}s`;
          timers.delete(p.toolCallId);
        }
        return;
      }
    }
    // Fallback: match by name (last unresolved)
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
        return;
      }
    }
  }

  function handle(t: any) {
    if (typeof t === "string") {
      flush(); parts.push({ type: "text", text: t });
    } else if (t.type === "token") {
      // flush accumulated thinking before starting text
      if (pendingThinking) { parts.push({ type: "reasoning", text: pendingThinking }); pendingThinking = ""; }
      pendingText += t.content || "";
    } else if (t.type === "thinking") {
      // flush accumulated text before starting thinking
      if (pendingText) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
      pendingThinking += t.content || "";
    } else if (t.type === "tool_start") {
      addToolCall(t.name, t.input, t.toolCallId, t.argsText);
    } else if (t.type === "tool_end") {
      flush();
      addToolEnd(t.name, t.output, t.toolCallId);
    }
  }

  return { handle, flush };
}

/** Convert agent interrupt token → TUI InterruptData */
function toInterruptData(t: any): InterruptData {
  if (t._ask) {
    return { type: "ask", message: t._ask.message, options: t._ask.options ?? [] };
  }
  return { type: "tool_approval", approvals: t.approvals ?? [] };
}

async function* streamAgent(
  generator: AsyncGenerator<any>,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>,
): AsyncGenerator<any, void> {
  const parts: any[] = [];
  let lastYieldTime = 0;
  const { handle, flush } = createTokenHandler(parts);

  for await (const token of generator) {
    if (abortSignal.aborted) break;

    if ((token as any).type === "interrupt") {
      flush();
      const interruptData = toInterruptData(token);
      setInterruptDataGlobal(interruptData);
      yield { content: [...parts] } as any;

      if (!onInterrupt) return;
      const choice = await onInterrupt(interruptData);
      setInterruptDataGlobal(null);

      const resumeArgs: any = { sessionId, streaming: true, resume: {} };
      resumeArgs.resume = choice.type === "ask"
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
