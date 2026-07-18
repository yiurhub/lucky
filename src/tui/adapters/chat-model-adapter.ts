import type { ChatModelAdapter } from "@assistant-ui/react-ink";
import { invoke } from "@/agents/index.js";
import type { AgentPhase } from "@/agents/state.js";
import type { InterruptResolve, InterruptData } from "@/tui/components/InterruptProvider.js";
import { setInterruptDataGlobal } from "@/tui/components/InterruptProvider.js";
import { setPhase, setProgress, clearPhase } from "../stores/phase-store.js";
import { resetSpinnerActivity, markSpinnerActivity } from "../stores/spinner-activity.js";
import { bumpUsage } from "../stores/usage-store.js";
import { getModeSnapshot } from "../stores/mode-store.js";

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
            const generator = await invoke(prompt, { sessionId: options.sessionId, streaming: true, mode: getModeSnapshot(), signal: abortSignal });
            yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
            return;
          }
          yield { content: result != null ? [{ type: "text", text: result }] : [], status: { type: "complete", reason: "stop" } };
          return;
        }
      }

      // CC model: `@name` mentions are plain text — the home agent's LLM
      // reaches a registered peer via its `subagent` tool, whose result
      // returns as a tool_result (exactly CC's Task tool). There is NO
      // deterministic pre-dispatch / fan-out at the input layer; the backend
      // agents route made the same call. The `<team>` roster + the @-dispatch
      // hint in the system prompt tell the LLM to route `@name` to
      // `subagent(name, …)`, so `@name` addressing works end-to-end without
      // bypassing the model or mirroring the user's message.
      const generator = await invoke(trimmed, { sessionId: options.sessionId, streaming: true, mode: getModeSnapshot(), signal: abortSignal });
      yield* streamAgent(generator, options.sessionId, abortSignal, options.onInterrupt);
    },
  };
}

/** Shared token handler — eliminates code duplication between normal and resume streams. */
function createTokenHandler(parts: any[], sessionId: string) {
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
    // Tag the tool-call with the current mode so the TUI's ToolCallCard can
    // decide whether to render a diff preview (default/plan) or fold raw
    // text (accept-edits — Claude Code parity: the user already trusts the
    // edit, skip the about-to-write diff and just show the result).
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

  // Part indices where a new AI reply (message_start) begins — the renderer
  // splits the flat parts array into one bubble per entry. The first reply
  // is implicit (index 0) so it is not recorded.
  const bubbleBounds: number[] = [];
  let firstMessage = true;

  function handle(t: any) {
    // Feed the bottom spinner's live probe: streamed reply chars become the
    // ↓N tokens proxy, any chunk keeps stall detection alive. Text-only delta
    // so reasoning/tool chunks mark activity without inflating the reply count.
    if (typeof t === "string") markSpinnerActivity(t.length);
    else if (t.type === "token") markSpinnerActivity((t.content || "").length);
    else markSpinnerActivity();

    if (t.type === "message_start") {
      // Flush pending so parts reflects everything before the boundary, then
      // record the split index for every reply after the first.
      flush();
      if (!firstMessage && parts.length > 0) bubbleBounds.push(parts.length);
      firstMessage = false;
      return;
    }
    if (t.type === "thinking_start") {
      // Close any open text/thinking so the next thinking tokens form a fresh
      // reasoning part — one ThinkingBlock per thought, never concatenated.
      flush();
      return;
    }
    if (t.type === "phase") {
      // Coarse graph phase → bottom status line (see phase-store / PhaseLoader).
      setPhase(t.phase as AgentPhase);
      return;
    }
    if (t.type === "progress") {
      // Compaction progress ratio (0..1) — drives CC's ProgressBar in
      // the PhaseLoader. Backend emits these as the LLM summary call
      // streams, so the bar fills smoothly during compression.
      setProgress(t.ratio);
      return;
    }
    if (t.type === "retry") {
      // CC parity: the retry chunk already keeps the spinner alive via the
      // generic markSpinnerActivity() branch above (anything that isn't a
      // token or string counts as activity). The key win is on the wire:
      // the retry happens inside the same callModel invocation so the
      // AIMessage id is reused and no new message_start fires — the user
      // sees ONE bubble, not "retry → retry → retry → answer".
      return;
    }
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

  return { handle, flush, getBounds: () => bubbleBounds };
}

/** Convert an agent `interrupt` StreamChunk → TUI InterruptData. The graph
 *  folds an ask into the approvals list as a `toolName:"ask"` entry (see
 *  extractInterrupt); recognise it here so ask renders through the ask surface
 *  rather than the tool-approval dialog. CC AskUserQuestion parity: the
 *  interrupt payload always carries `args.questions: [...]`. */
function toInterruptData(t: any): InterruptData {
  if (t._ask) {
    return { type: "ask", questions: t._ask.questions ?? [] };
  }
  // `t.approvals` is an opaque stream token (ApprovalEntry[]); typed loosely
  // here so the ask-detection read and the tool_approval return both type-check
  // against the discriminated InterruptData union.
  const approvals = (t.approvals ?? []) as any[];
  if (approvals.length && approvals.every((a: any) => a.toolName === "ask")) {
    return { type: "ask", questions: approvals[0]?.args?.questions ?? [] };
  }
  return { type: "tool_approval", approvals };
}

async function* streamAgent(
  generator: AsyncGenerator<any>,
  sessionId: string,
  abortSignal: AbortSignal,
  onInterrupt?: (data: InterruptData) => Promise<InterruptResolve>,
): AsyncGenerator<any, void> {
  // Reset coarse phase for the new turn — the store otherwise holds the
  // previous turn's terminal phase until the first `phase` chunk arrives.
  clearPhase();
  // Zero the spinner's per-turn activity probe (token count + stall clock).
  resetSpinnerActivity();
  const parts: any[] = [];
  // Yield cadence caps the render rate so a token flood doesn't drown React
  // in re-renders. Chunks update `parts` immediately; only the yield is
  // throttled — ~33ms ≈ 30fps, smooth without backlog.
  const FRAME_MS = 33;
  let lastYieldTime = 0;
  const { handle, flush, getBounds } = createTokenHandler(parts, sessionId);

  // Snapshot parts + current bubble boundaries. The local runtime replaces
  // message content each yield and merges metadata.custom, so bubbleBounds
  // reaches the renderer live.
  const snap = (extra?: Record<string, unknown>) => ({
    content: [...parts],
    metadata: { custom: { bubbleBounds: getBounds() } },
    ...extra,
  });

  for await (const token of generator) {
    if (abortSignal.aborted) break;

    if ((token as any).type === "interrupt") {
      flush();
      const interruptData = toInterruptData(token);
      setInterruptDataGlobal(interruptData);
      yield snap() as any;

      if (!onInterrupt) return;
      const choice = await onInterrupt(interruptData);
      setInterruptDataGlobal(null);

      const resumeArgs: any = { sessionId, streaming: true, resume: {}, mode: getModeSnapshot(), signal: abortSignal };
      // CC AskUserQuestion parity: ask resumes always carry the answers
      // map keyed by full question text (multi-select labels are
      // comma-joined by the picker to match the upstream tool's
      // flatten-into-string contract).
      resumeArgs.resume = choice.type === "ask" ? { answers: choice.value.answers } : choice.value;

      const resumeGen = await invoke("", resumeArgs);
      for await (const rt of resumeGen) {
        if (abortSignal.aborted) break;
        handle(rt as any);
        if (Date.now() - lastYieldTime >= FRAME_MS) { lastYieldTime = Date.now(); yield snap() as any; }
      }

      flush();
      clearPhase();
      bumpUsage();
      yield snap({ status: { type: "complete", reason: "stop" } as const }) as any;
      return;
    }

    handle(token as any);
    if (Date.now() - lastYieldTime >= FRAME_MS) { lastYieldTime = Date.now(); yield snap() as any; }
  }

  flush();
  clearPhase();
  bumpUsage();
  yield snap({ status: { type: "complete", reason: "stop" } as const }) as any;
}
