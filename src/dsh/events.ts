/** Wire-frame → SessionEvent dual projection (dsh parity).
 *
 *  A stateful per-session sink that turns the agent loop's IResponseMessage
 *  wire stream into canonical dsh session events, appended beside the wire
 *  (parallel projection — the SSE path is untouched). Turn/step boundaries
 *  are driven by the pipe (dshTurnStart/dshTurnEnd); chunks flow through
 *  dshSinkChunk. Every append is contained: a dsh-side failure logs but
 *  never breaks the chat stream. */
import type { Session } from "@deepseek-ai/dsh-session";
import { createMessage, type AssistantMessage, type CallId, type ContentBlock, type UserMessage } from "@deepseek-ai/dsh-llm";
import type { IResponseMessage, ThinkingData, ToolGroupItem, FinishUsage, ContentData } from "../agents/wire.js";
import { getDshSession } from "./loop.js";
import logger from "../utils/logger.js";

const log = logger("dsh-events");

/** Why a turn ended, in dsh's TurnEndReason vocabulary (the subset lucky
 *  produces). `aborted` carries dsh's `reason` field (`legacy` - lucky has no
 *  structured cancel cause); `error` uses dsh's flattened `{message, code}`
 *  LlmFailure form. */
export type TurnEndReason = { kind: "completed" } | { kind: "blocked" } | { kind: "aborted"; reason: { kind: "legacy" } } | { kind: "error"; error: { message: string; code: string } };

interface TurnState {
  turn: number;
  step: number;
  stepOpen: boolean;
  text: string;
  reasoning: string;
  toolArgs: Map<string, unknown>;
  sawTools: boolean;
}

/** Live turn state per session id (one turn per session at a time — inflight gate). */
const turns = new Map<string, TurnState>();

function append(session: Session, type: string, data: unknown, surface?: { surfaceOp: "append" }): void {
  try {
    if (surface) (session as unknown as { append(t: string, d: unknown, s: unknown): unknown }).append(type, data, surface);
    else (session as unknown as { append(t: string, d: unknown): unknown }).append(type, data);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, type }, "dsh session append failed");
  }
}

/** content payload → plain string (the wire allows string | {content} objects). */
function textOf(data: unknown): string {
  if (typeof data === "string") return data;
  const c = (data as ContentData | undefined) as { content?: string } | undefined;
  return c?.content ?? "";
}

/** Open a turn (and its first step) in the dsh log. Called by the pipe before the first chunk. */
export function dshTurnStart(sid: string, turnId: string): void {
  const session = getDshSession(sid);
  if (!session) return;
  const turn = (session.events.filter((e) => e.type === "turn/start").length) + 1;
  turns.set(sid, { turn, step: 1, stepOpen: true, text: "", reasoning: "", toolArgs: new Map(), sawTools: false });
  append(session, "turn/start", { turn });
  append(session, "step/start", { turn, step: 1 });
  void turnId;
}

/** Close the open step (if any). */
function closeStep(session: Session, st: TurnState): void {
  if (!st.stepOpen) return;
  append(session, "step/end", { turn: st.turn, step: st.step });
  st.stepOpen = false;
}

/** Start the next step — used when assistant content resumes after tools (a new model call). */
function nextStep(session: Session, st: TurnState): void {
  closeStep(session, st);
  st.step += 1;
  st.stepOpen = true;
  append(session, "step/start", { turn: st.turn, step: st.step });
}

/** Flush the accumulated assistant message for this turn (content blocks + usage). */
function flushAssistant(session: Session, st: TurnState, usage?: { inputTokens: number; outputTokens: number }): void {
  const blocks: ContentBlock[] = [];
  if (st.reasoning) blocks.push({ type: "reasoning", text: st.reasoning });
  if (st.text) blocks.push({ type: "text", text: st.text });
  if (blocks.length === 0 && usage === undefined) return;
  const message = createMessage({
    role: "assistant",
    content: blocks,
    source: { kind: "model", provider: provenance.provider, model: provenance.model },
  }) as AssistantMessage;
  append(session, "assistant/message", { turn: st.turn, step: st.step, message, ...(usage ? { usage } : {}) }, { surfaceOp: "append" });
  st.text = "";
  st.reasoning = "";
}

/** Close a turn in the dsh log. Called by the pipe on completion / park / abort. */
export function dshTurnEnd(sid: string, reason: TurnEndReason): void {
  const session = getDshSession(sid);
  const st = turns.get(sid);
  if (!session || !st) return;
  try {
    if (reason.kind === "error") flushAssistant(session, st);
    else flushAssistant(session, st);
    closeStep(session, st);
    append(session, "turn/end", { turn: st.turn, reason });
  } finally {
    turns.delete(sid);
  }
}

/** Record one user message entering a turn (appended by ensureLuckyAgent at runMessage). */
export function dshUserMessage(sid: string, text: string): void {
  const session = getDshSession(sid);
  if (!session) return;
  const message = createMessage({ role: "user", content: [{ type: "text", text }], source: { kind: "user" } }) as UserMessage;
  append(session, "user/message", message, { surfaceOp: "append" });
}

/** Project one wire frame into the dsh log. No-op when the session has no live dsh twin. */
export function dshSinkChunk(sid: string, frame: IResponseMessage): void {
  const session = getDshSession(sid);
  const st = turns.get(sid);
  if (!session || !st) return;
  try {
    switch (frame.type) {
      case "text":
      case "content": {
        const delta = textOf(frame.data);
        if (!delta) return;
        if (st.sawTools) { nextStep(session, st); st.sawTools = false; }
        st.text += delta;
        append(session, "assistant/chunk", { turn: st.turn, step: st.step, chunk: { type: "text-delta", index: 0, text: delta } });
        return;
      }
      case "thinking": {
        const d = frame.data as ThinkingData;
        if (!d?.content) return;
        if (st.sawTools) { nextStep(session, st); st.sawTools = false; }
        st.reasoning += d.content;
        append(session, "assistant/chunk", { turn: st.turn, step: st.step, chunk: { type: "reasoning-delta", index: 0, text: d.content } });
        return;
      }
      case "tool_group": {
        const items = (frame.data as ToolGroupItem[]) ?? [];
        for (const item of items) {
          if (!st.toolArgs.has(item.call_id) && item.status !== "Pending" && item.status !== "Confirming") {
            st.toolArgs.set(item.call_id, true);
            // Known deviation: dsh logs the raw model-argument JSON here, but
            // lucky's wire tool_group frame carries only a display description
            // (raw args live in the checkpoint, not the projection stream) -
            // the dsh call card renders from the description placeholder.
            append(session, "tool/call", {
              turn: st.turn,
              step: st.step,
              callId: item.call_id as unknown as CallId,
              name: item.name,
              arguments: JSON.stringify({ description: item.description }),
            });
          }
          if (item.status === "Success" || item.status === "Error" || item.status === "Canceled") {
            const text = typeof item.result_display === "string"
              ? item.result_display
              : item.result_display ? JSON.stringify(item.result_display) : "";
            const message = createMessage({
              role: "user",
              content: [{ type: "tool-result", toolCallId: item.call_id as unknown as CallId, content: [{ type: "text", text }] }],
              source: { kind: "tool", callId: item.call_id as unknown as CallId },
            });
            append(session, "tool/result", {
              turn: st.turn,
              step: st.step,
              message,
              ...(item.status === "Error" ? { error: { name: item.name, code: "TOOL_ERROR" } } : {}),
            }, { surfaceOp: "append" });
            st.sawTools = true;
          }
        }
        return;
      }
      case "permission": {
        // Capture the tool call's real arguments for the pending tool/call.
        const d = frame.data as { call_id?: string; args?: unknown } | undefined;
        if (d?.call_id) st.toolArgs.set(d.call_id, d.args ?? true);
        return;
      }
      case "finish": {
        const u = frame.data as FinishUsage | undefined;
        flushAssistant(session, st, u && (u.input_tokens ?? u.output_tokens) !== undefined
          ? { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 }
          : undefined);
        return;
      }
      default:
        return;
    }
  } catch (e) {
    log.warn({ err: (e as Error)?.message, type: frame.type }, "dsh sink chunk failed");
  }
}

/** Provider/model provenance for assistant messages — resolved lazily from the live config. */
function dshProvider(_sid: string): string {
  return provenance.provider;
}
function dshModel(_sid: string): string {
  return provenance.model;
}
let provenance = { provider: "lucky", model: "lucky-agent" };

/** Wrap a non-piped generator (the headless runTurn path) with the same turn
 *  lifecycle tap pipeTurn applies: turn boundaries + per-chunk projection. */
export async function* tapDshTurn<T>(gen: AsyncGenerator<any, T>, sid: string): AsyncGenerator<any, T> {
  let started = false;
  try {
    while (true) {
      const { value, done } = await gen.next();
      if (done) return value;
      if (!started) {
        dshTurnStart(sid, String((value as { turn_id?: string })?.turn_id ?? ""));
        started = true;
      }
      if (value && typeof value === "object" && !(value as { __park?: unknown }).__park) {
        dshSinkChunk(sid, value as IResponseMessage);
      }
      yield value;
    }
  } finally {
    if (started) dshTurnEnd(sid, { kind: "completed" });
  }
}
