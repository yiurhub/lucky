import type { ChatModelAdapter } from "@/tui/stubs/aui-react-ink.js";
import { invoke } from "@/agents/index.js";
import type { AgentPhase } from "@/agents/core/state.js";
import type { InterruptResolve, InterruptData } from "@/tui/components/InterruptProvider.js";
import { setInterruptDataGlobal } from "@/tui/components/InterruptProvider.js";
import { setPhase, setProgress, clearPhase } from "@/tui/stores/phase-store.js";
import { resetSpinnerActivity, markSpinnerActivity } from "@/tui/stores/spinner-activity.js";
import { bumpUsage } from "@/tui/stores/usage-store.js";
import { getModeSnapshot } from "@/tui/stores/mode-store.js";

export interface ChatModelAdapterOptions {
  sessionId: string;
  onCommand?: (text: string) => Promise<{ handled: boolean; result?: string; prompt?: string }>;
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>;
}

export function createChatModelAdapter(options: ChatModelAdapterOptions): ChatModelAdapter {
  return {
    async *run({ messages, abortSignal }) {
      try {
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
              const generator = await invoke(prompt, { sessionId: options.sessionId, streaming: true, mode: getModeSnapshot(), signal: abortSignal });
              yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
              return;
            }
            if (result != null) {
              yield { content: [{ type: "text", text: result }], status: { type: "complete", reason: "stop" } };
              return;
            }
            // silent command (e.g. /compact): it already drove the thread
            // itself via thread.reset — yield a bare status so the stream
            // doesn't append a bubble (an empty content array would still
            // clobber the tail of the just-reset list).
            yield { status: { type: "complete", reason: "stop" } };
            return;
          }
        }

        const generator = await invoke(trimmed, { sessionId: options.sessionId, streaming: true, mode: getModeSnapshot(), signal: abortSignal });
        yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // CC parity: yield the raw error string so AssistantTextMessage's
        // error branches (rate-limit, prompt-too-long, api-error prefix, …)
        // can detect + render it red inside a MessageResponse. No "⚠ Error:"
        // wrapper — CC doesn't add one and it would mask those branches.
        yield { content: [{ type: "text", text: msg }], status: { type: "incomplete", reason: "error", error: msg } as any };
      }
    },
  };
}

/** Shared token handler — eliminates code duplication between normal and resume streams. */
function createTokenHandler(parts: any[], sessionId: string) {
  const timers = new Map<string, number>();
  const emittedToolIds = new Set<string>();
  let pendingText = "";
  let pendingThinking = "";

  function flush() {
    if (pendingText && pendingText.trim()) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
    else { pendingText = ""; }
    if (pendingThinking) { parts.push({ type: "reasoning", text: pendingThinking }); pendingThinking = ""; }
  }

  function addToolCall(name: string, input: any, toolCallId?: string, argsText?: string) {
    flush();
    const tcId = toolCallId || crypto.randomUUID();
    if (emittedToolIds.has(tcId)) return;
    emittedToolIds.add(tcId);

    const parsed = typeof input === "object" && input !== null ? input
      : typeof input === "string"
        ? (() => { try { return JSON.parse(input); } catch { return {}; } })()
        : {};
    timers.set(tcId, Date.now());
    const mode = getModeSnapshot();
    parts.push({
      type: "tool-call", toolCallId: tcId, toolName: name || "",
      args: parsed,
      argsText: argsText ?? (typeof input === "string" ? input : JSON.stringify(input ?? {})),
      skipDiff: mode === "accept-edits",
    });
  }

  function addToolEnd(name: string, output: any, toolCallId?: string) {
    flush();
    const result = typeof output === "string" ? output : String(output ?? "");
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
    if (typeof t === "string") markSpinnerActivity(t.length);
    else if (t.type === "content") markSpinnerActivity((t.data || "").length);
    else markSpinnerActivity();

    // Old chunk types no longer exist
    if (t.type === "message_start" || t.type === "thinking_start" || t.type === "phase" || t.type === "progress" || t.type === "retry" || t.type === "token" || t.type === "thinking" || t.type === "tool_start" || t.type === "tool_end") {
      return; // These are gone
    }

    // New IResponseMessage types
    if (t.type === "start") { flush(); return; }
    if (t.type === "content") {
      const content = typeof t.data === "string" ? t.data : (t.data?.content ?? "");
      if (pendingThinking) { parts.push({ type: "reasoning", text: pendingThinking }); pendingThinking = ""; }
      pendingText += content;
    } else if (t.type === "thinking") {
      if (pendingText) { parts.push({ type: "text", text: pendingText }); pendingText = ""; }
      pendingThinking += t.data?.content || "";
    } else if (t.type === "tool_group") {
      flush();
      const tools = t.data || [];
      for (const tool of tools) {
        if (tool.status === "Executing") {
          addToolCall(tool.name, { description: tool.description }, tool.call_id, tool.description);
        } else {
          addToolEnd(tool.name, tool.result_display || "", tool.call_id);
        }
      }
    } else if (t.type === "tips") {
      // Optional: could display tips in the UI
    } else if (t.type === "finish") {
      // Update usage store (bumpUsage takes no args - reads from store)
      bumpUsage();
    }
  }

  return { handle, flush, pending: () => ({ text: pendingText, thinking: pendingThinking }) };
}

/** Convert an IResponseMessage permission/ask frame → TUI InterruptData. */
function toInterruptData(t: any): InterruptData {
  if (t.type === "ask") {
    const questions = t.data?.questions ?? [];
    return { type: "ask", questions };
  }
  if (t.type === "permission") {
    const confirmation = t.data;
    // Convert IConfirmation to approval format
    const approvals = [{
      toolCallId: confirmation.call_id,
      toolName: confirmation.title || "tool",
      args: {}, // Not populated in permission frame
      riskLevel: "medium" as "low" | "medium" | "high",
      reason: confirmation.description,
    }];
    return { type: "tool_approval", approvals };
  }
  // Fallback for old-style interrupt (shouldn't happen with new wire format)
  const approvals = (t.data?.approvals ?? []) as any[];
  if (approvals.length > 0 && approvals.every((a: any) => a.toolName === "ask")) {
    const questions = approvals[0]?.args?.questions ?? [];
    return { type: "ask", questions };
  }
  return { type: "tool_approval", approvals };
}

/** Process a resume stream after an interrupt resolves. Recursive — if the
 *  resume stream itself produces an interrupt (e.g. a second tool approval),
 *  handleInterrupt re-enters to process it. This fixes the "second approval
 *  hangs" bug where streamAgent exited after the first interrupt without
 *  processing subsequent ones in the resume stream. */
async function* handleInterrupt(
  token: any,
  parts: any[],
  handle: (t: any) => void,
  flush: () => void,
  snap: (extra?: Record<string, unknown>) => any,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>,
  FRAME_MS = 33,
): AsyncGenerator<any, void> {
  flush();
  const interruptData = toInterruptData(token);
  setInterruptDataGlobal(interruptData);
  // Yield with a fresh content array reference so the @assistant-ui/store
  // snapshot comparison (Object.is) detects a change and triggers _notifySubscribers.
  yield snap({ content: [...parts, ...parts.length ? [] : [{ type: "text", text: "" }]] }) as any;

  if (!onInterrupt) return;
  const choice = await onInterrupt(interruptData);

  const resumeArgs: any = { sessionId, streaming: true, resume: {}, mode: getModeSnapshot(), signal: abortSignal };
  resumeArgs.resume = choice.type === "ask" ? { answers: choice.value.answers } : choice.value;

  const resumeGen = await invoke("", resumeArgs);
  let lastYieldTime = 0;
  for await (const rt of resumeGen) {
    if (abortSignal.aborted) break;
    if ((rt as any).type === "permission" || (rt as any).type === "ask") {
      // Nested interrupt: recursively handle (e.g. second tool approval
      // after the first resolved). yield* delegates to the inner generator
      // so all its yields reach the outer caller.
      yield* handleInterrupt(rt, parts, handle, flush, snap, sessionId, abortSignal, onInterrupt, FRAME_MS);
      continue;
    }
    handle(rt as any);
    if (Date.now() - lastYieldTime >= FRAME_MS) { lastYieldTime = Date.now(); yield snap() as any; }
  }
}

async function* streamAgent(
  generator: AsyncGenerator<any>,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>,
): AsyncGenerator<any, void> {
  clearPhase();
  resetSpinnerActivity();
  const parts: any[] = [];
  const FRAME_MS = 33;
  let lastYieldTime = 0;
  const { handle, flush, pending } = createTokenHandler(parts, sessionId);

  // Include the in-flight text/thinking (pendingText/pendingThinking) in every
  // snapshot so the assistant reply streams live token-by-token. Without this,
  // text only commits to `parts` at message/thinking/tool boundaries — so a
  // pure-text reply is invisible until the final flush, which is the visible
  // gap vs CC's StreamingMarkdown.
  const snap = (extra?: Record<string, unknown>) => {
    const { text: pt, thinking: pth } = pending();
    const tail: any[] = [];
    if (pt) tail.push({ type: "text", text: pt });
    if (pth) tail.push({ type: "reasoning", text: pth });
    return { content: [...parts, ...tail], ...extra };
  };

  try {
    for await (const token of generator) {
      if (abortSignal.aborted) break;

      // Sub-agent / peer chunks (a `subagent` / `send_message` dispatch) arrive
      // tagged `agent` on the parent's stream (executeTools re-yields them).
      // Render their tool_start / tool_end / phase inline (CC Task parity — the
      // sub-agent's activity shows in the transcript), but SKIP their token
      // text: the sub-agent's reply lands in the SubAgentCard summary, and
      // pushing it into the parent's reply parts would pollute the home message.
      const agentTag = (token as any)?.agent;
      if (agentTag && agentTag !== "main" && (token as any).type === "content") continue;

      if ((token as any).type === "permission" || (token as any).type === "ask") {
        // Delegate to recursive interrupt handler. yield* forwards all
        // intermediate snaps (interrupt UI + resume progress) to the caller.
        yield* handleInterrupt(token, parts, handle, flush, snap, sessionId, abortSignal, onInterrupt, FRAME_MS);
        // All interrupts (including nested) resolved — stream complete.
        flush();
        clearPhase();
        setInterruptDataGlobal(null);
        bumpUsage();
        yield snap({ status: { type: "complete", reason: "stop" } as const }) as any;
        return;
      }

      handle(token as any);
      if (Date.now() - lastYieldTime >= FRAME_MS) { lastYieldTime = Date.now(); yield snap() as any; }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // CC parity: push the raw error string (no "\n⚠ Error:" wrapper — the
    // leading newline pushed the body to its own line under the ● dot, and
    // the prefix masked AssistantTextMessage's rate-limit / api-error
    // branches). Raw text renders inline with ●, or red in a MessageResponse
    // when a branch matches.
    parts.push({ type: "text", text: msg });
    flush();
    clearPhase();
    setInterruptDataGlobal(null);
    yield snap({ status: { type: "incomplete", reason: "error", error: msg } as any }) as any;
    return;
  }

  flush();
  clearPhase();
  setInterruptDataGlobal(null);
  bumpUsage();
  yield snap({ status: { type: "complete", reason: "stop" } as const }) as any;
}
