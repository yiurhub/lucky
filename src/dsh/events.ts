/** Wire-frame → SessionEvent dual projection (dsh parity).
 *
 *  A stateful per-session sink that turns the agent loop's IResponseMessage
 *  wire stream into canonical dsh session events, appended beside the wire
 *  (parallel projection — the SSE path is untouched). Turn/step boundaries
 *  are driven by the pipe (dshTurnStart/dshTurnEnd); chunks flow through
 *  dshSinkChunk. Every append is contained: a dsh-side failure logs but
 *  never breaks the chat stream.
 *
 *  Step semantics mirror the upstream agent loop (one step = one model call
 *  plus the tool executions it requested): the step's assistant/message is
 *  flushed when its first tool call lands, tool/call + tool/result append
 *  inside that step, and model content after tools opens the next step. */
import type { Session } from '@deepseek-ai/dsh-session';
import {
  createMessage,
  type AssistantMessage,
  type CallId,
  type ContentBlock,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm';
import type { IResponseMessage, ThinkingData, FinishUsage, ContentData } from '../agents/wire.js';
import { getDshSession, flushDshTwin } from './loop.js';
import logger from '../utils/logger.js';

const log = logger('dsh-events');

/** Why a turn ended, in dsh's TurnEndReason vocabulary (the subset lucky
 *  produces). `aborted` carries dsh's `reason` field (`user` — lucky aborts
 *  originate from the client channel; `legacy` kept for unknown causes);
 *  `error` uses dsh's flattened `{message, code}` LlmFailure form. */
export type TurnEndReason =
  | { kind: 'completed' }
  | { kind: 'blocked' }
  | { kind: 'aborted'; reason: { kind: 'user' } | { kind: 'legacy' } }
  | { kind: 'error'; error: { message: string; code: string } };

interface TurnState {
  turn: number;
  step: number;
  stepOpen: boolean;
  text: string;
  reasoning: string;
  /** Whether this step's assistant/message has been flushed yet. */
  flushed: boolean;
  /** A finished tool call landed in this step — the next model-driven content opens a new step. */
  sawTools: boolean;
}

/** Live turn state per session id (one turn per session at a time — inflight gate). */
const turns = new Map<string, TurnState>();

/** Tool identity (name + raw argument JSON + result state) per call id, per
 *  session. Survives turn state: a park/resume re-drives completion frames
 *  into a NEW turn state, and their tool/call must cite the args the
 *  pre-park running frame carried. Unfinished entries are finalized with a
 *  synthetic aborted result at turn end (upstream's skipped-call parity), so
 *  every tool/call keeps its paired tool/result. */
interface CallRecord {
  name: string;
  argsJson: string;
  /** The tool/result has been appended (or synthesized at turn end). */
  done: boolean;
}

const callRecords = new Map<string, Map<string, CallRecord>>();

function callRecord(sid: string): Map<string, CallRecord> {
  let m = callRecords.get(sid);
  if (!m) {
    m = new Map();
    callRecords.set(sid, m);
  }
  return m;
}

function append(session: Session, type: string, data: unknown, surface?: { surfaceOp: 'append' }): void {
  try {
    if (surface)
      (session as unknown as { append(t: string, d: unknown, s: unknown): unknown }).append(type, data, surface);
    else (session as unknown as { append(t: string, d: unknown): unknown }).append(type, data);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, type }, 'dsh session append failed');
  }
}

/** content payload → plain string (the wire allows string | {content} objects). */
function textOf(data: unknown): string {
  if (typeof data === 'string') return data;
  const c = data as ContentData | undefined as { content?: string } | undefined;
  return c?.content ?? '';
}

// ── provenance ──
// Resolved from the live config + session binding at turn start (async
// refresh); flushes read the last resolved value, falling back to the
// lucky-agent placeholder until the first refresh lands.

const provenanceBySid = new Map<string, { provider: string; model: string }>();
const DEFAULT_PROVENANCE = { provider: 'lucky', model: 'lucky-agent' };

function provenanceFor(sid: string): { provider: string; model: string } {
  return provenanceBySid.get(sid) ?? DEFAULT_PROVENANCE;
}

/** Refresh the session's model provenance from the live config + session
 *  binding (fire-and-forget; flushes land seconds later and pick it up). */
function refreshProvenance(sid: string): void {
  void (async () => {
    try {
      const { resolveModelId } = await import('../agents/runtime/model-resolver.js');
      const { getSession } = await import('../services/session/sessions.js');
      const { loadConfig } = await import('../config/index.js');
      const { getEffectiveModelConfig } = await import('../services/providers/providers.js');
      const primary = loadConfig().defaults?.model?.primary || '';
      const modelId = await resolveModelId(sid, primary, getSession);
      const cfg = getEffectiveModelConfig(modelId);
      const bare = modelId.includes('/') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId;
      provenanceBySid.set(sid, { provider: cfg?.provider ?? DEFAULT_PROVENANCE.provider, model: bare });
    } catch (e) {
      log.debug({ err: (e as Error)?.message, sid }, 'provenance refresh failed');
    }
  })();
}

/** User message awaiting its turn — runMessage records the message BEFORE the
 *  stream starts, but dsh-native order places it INSIDE the turn (after
 *  step/start, before the first assistant chunk; upstream agent.ts appends it
 *  right after step/start). Stashed here and flushed by dshTurnStart. */
const pendingUser = new Map<string, string>();

/** Open a turn (and its first step) in the dsh log. Called by the pipe before the first chunk. */
export function dshTurnStart(sid: string, turnId: string): void {
  const session = getDshSession(sid);
  if (!session) return;
  const turn = session.events.filter((e) => e.type === 'turn/start').length + 1;
  turns.set(sid, { turn, step: 1, stepOpen: true, text: '', reasoning: '', flushed: false, sawTools: false });
  refreshProvenance(sid);
  append(session, 'turn/start', { turn });
  append(session, 'step/start', { turn, step: 1 });
  // The turn's user message rides inside step 1 (native order) — runMessage
  // stashed it before the stream existed.
  const pending = pendingUser.get(sid);
  if (pending !== undefined) {
    pendingUser.delete(sid);
    appendUserMessage(session, pending);
  }
  void turnId;
}

/** Close the open step (if any). */
function closeStep(session: Session, st: TurnState): void {
  if (!st.stepOpen) return;
  append(session, 'step/end', { turn: st.turn, step: st.step });
  st.stepOpen = false;
}

/** Start the next step — used when assistant content resumes after tools (a new model call). */
function nextStep(session: Session, st: TurnState): void {
  closeStep(session, st);
  st.step += 1;
  st.stepOpen = true;
  st.flushed = false;
  append(session, 'step/start', { turn: st.turn, step: st.step });
}

/** Flush the accumulated assistant message for this step (content blocks +
 *  usage). `force` writes an empty-stream message so a pure tool-call step
 *  still carries its assistant node in derived history (upstream's
 *  known-empty allowance on `assistant/message`). */
function flushAssistant(session: Session, st: TurnState, usage?: TokenUsage, force = false): void {
  if (st.flushed) return;
  const blocks: ContentBlock[] = [];
  if (st.reasoning) blocks.push({ type: 'reasoning', text: st.reasoning });
  if (st.text) blocks.push({ type: 'text', text: st.text });
  if (blocks.length === 0 && usage === undefined && !force) return;
  const { provider, model } = provenanceFor(session.header.id as string);
  const message = createMessage({
    role: 'assistant',
    content: blocks,
    source: { kind: 'model', provider, model },
  }) as AssistantMessage;
  append(
    session,
    'assistant/message',
    { turn: st.turn, step: st.step, message, ...(usage ? { usage } : {}) },
    { surfaceOp: 'append' }
  );
  st.text = '';
  st.reasoning = '';
  st.flushed = true;
}

/** Close a turn in the dsh log. Called by the pipe on completion / park / abort. */
export function dshTurnEnd(sid: string, reason: TurnEndReason): void {
  const session = getDshSession(sid);
  const st = turns.get(sid);
  if (!session || !st) return;
  try {
    // Synthetic results for calls whose completion frame never arrived
    // (aborted / budget-exhausted turn) — upstream's appendSkippedToolCall
    // parity: every tool/call keeps its paired tool/result.
    const records = callRecord(sid);
    for (const [callId, rec] of records) {
      if (rec.done) continue;
      appendToolResult(
        session,
        st,
        callId,
        rec.name,
        'Error: tool call aborted before dispatch',
        true,
        'ABORTED_BEFORE_DISPATCH'
      );
      rec.done = true;
    }
    flushAssistant(session, st);
    closeStep(session, st);
    append(session, 'turn/end', { turn: st.turn, reason });
  } finally {
    turns.delete(sid);
    // Durability: the checkpoint policy's listeners only fire inside the
    // upstream AgentLoop, so lucky-engine turns must flush their own twin.
    flushDshTwin(sid);
  }
}

/** Append one tool/result surface event linked to its tool/call. */
function appendToolResult(
  session: Session,
  st: TurnState,
  callId: string,
  name: string,
  text: string,
  failed: boolean,
  code?: string
): void {
  const message = createMessage({
    role: 'user',
    content: [{ type: 'tool-result', toolCallId: callId as unknown as CallId, content: [{ type: 'text', text }] }],
    source: { kind: 'tool', callId: callId as unknown as CallId },
  });
  append(
    session,
    'tool/result',
    {
      turn: st.turn,
      step: st.step,
      message,
      ...(failed ? { error: { name, code: code ?? 'TOOL_ERROR' } } : {}),
    },
    { surfaceOp: 'append' }
  );
}

/** Map a finished turn's final loop state onto the dsh TurnEndReason
 *  vocabulary: `terminalReason: "aborted_streaming"` → aborted/user; the
 *  last recorded GraphError → error/LlmFailure-flat (code UNKNOWN unless the
 *  error carried one); otherwise completed. */
export function dshReasonFromFinalState(finalState: unknown): TurnEndReason {
  const s = (finalState ?? {}) as {
    errors?: Array<{ message?: string; code?: string }>;
    metadata?: { terminalReason?: string };
  };
  if (s.metadata?.terminalReason === 'aborted_streaming') return { kind: 'aborted', reason: { kind: 'user' } };
  const err = s.errors?.[s.errors.length - 1];
  if (err?.message) return { kind: 'error', error: { message: err.message, code: err.code ?? 'UNKNOWN' } };
  return { kind: 'completed' };
}

/** Append one user/message event (native surface shape). */
function appendUserMessage(session: Session, text: string): void {
  const message = createMessage({
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }) as UserMessage;
  append(session, 'user/message', message, { surfaceOp: 'append' });
}

/** Record one user message entering a turn (called by ensureLuckyAgent at
 *  runMessage, BEFORE the stream starts). Native order places it inside the
 *  turn's first step, so it is stashed for dshTurnStart to flush; a message
 *  arriving mid-turn (steer/followup) appends in place. Empty text never
 *  logs (native batches carry real content). */
export function dshUserMessage(sid: string, text: string): void {
  if (!text.trim()) return;
  if (!turns.has(sid)) {
    pendingUser.set(sid, text);
    return;
  }
  const session = getDshSession(sid);
  if (!session) {
    pendingUser.set(sid, text);
    return;
  }
  appendUserMessage(session, text);
}

/** tool_call wire frame payload — the live frame the loop emits (the former
 *  `tool_group` snapshot never had a producer on this wire). */
interface ToolCallFrameData {
  call_id: string;
  name: string;
  /** Raw streamed argument JSON; absent → serialized from `input`/`args`. */
  raw_args?: string;
  args?: unknown;
  input?: unknown;
  status: 'running' | 'completed' | 'error';
  output?: string;
  error?: string;
}

/** Project one wire frame into the dsh log. No-op when the session has no live dsh twin. */
export function dshSinkChunk(sid: string, frame: IResponseMessage): void {
  const session = getDshSession(sid);
  const st = turns.get(sid);
  if (!session || !st) return;
  try {
    switch (frame.type) {
      case 'text':
      case 'content': {
        const delta = textOf(frame.data);
        if (!delta) return;
        if (st.sawTools) {
          nextStep(session, st);
          st.sawTools = false;
        }
        st.text += delta;
        append(session, 'assistant/chunk', {
          turn: st.turn,
          step: st.step,
          chunk: { type: 'text-delta', index: 0, text: delta },
        });
        return;
      }
      case 'thinking': {
        const d = frame.data as ThinkingData;
        if (!d?.content) return;
        if (st.sawTools) {
          nextStep(session, st);
          st.sawTools = false;
        }
        st.reasoning += d.content;
        append(session, 'assistant/chunk', {
          turn: st.turn,
          step: st.step,
          chunk: { type: 'reasoning-delta', index: 0, text: d.content },
        });
        return;
      }
      case 'tool_call': {
        const d = frame.data as ToolCallFrameData;
        if (!d?.call_id) return;
        const records = callRecord(sid);
        // First sighting: flush the requesting step's assistant message,
        // open a fresh step when tools already ran here, then log the call
        // with the raw model-argument JSON (the dsh contract).
        let rec = records.get(d.call_id);
        if (!rec) {
          if (st.sawTools) {
            nextStep(session, st);
            st.sawTools = false;
          }
          flushAssistant(session, st, undefined, true);
          const argsJson =
            typeof d.raw_args === 'string' && d.raw_args ? d.raw_args : JSON.stringify(d.input ?? d.args ?? {});
          rec = { name: d.name, argsJson, done: false };
          records.set(d.call_id, rec);
          append(session, 'tool/call', {
            turn: st.turn,
            step: st.step,
            callId: d.call_id as unknown as CallId,
            name: d.name,
            arguments: argsJson,
          });
        }
        if ((d.status === 'completed' || d.status === 'error') && !rec.done) {
          const failed = d.status === 'error';
          const text = failed ? (d.error ?? 'tool failed') : (d.output ?? '');
          appendToolResult(session, st, d.call_id, d.name, text, failed);
          rec.done = true;
          st.sawTools = true;
        }
        return;
      }
      case 'finish': {
        const u = frame.data as FinishUsage | undefined;
        flushAssistant(session, st, tokenUsageOf(u));
        return;
      }
      default:
        return;
    }
  } catch (e) {
    log.warn({ err: (e as Error)?.message, type: frame.type }, 'dsh sink chunk failed');
  }
}

/** Wire finish usage (turn totals) → dsh TokenUsage. dsh's counts are
 *  DISJOINT (`inputTokens` is uncached input only), so the cache split is
 *  subtracted out when present; totals-only wires degrade to inputTokens =
 *  total − cached. */
function tokenUsageOf(u: FinishUsage | undefined): TokenUsage | undefined {
  if (!u) return undefined;
  const input = typeof u.input_tokens === 'number' ? u.input_tokens : 0;
  const output = typeof u.output_tokens === 'number' ? u.output_tokens : null;
  if (u.input_tokens === undefined && output === null) return undefined;
  const cacheRead = typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : 0;
  const cacheWrite = typeof u.cache_write_tokens === 'number' ? u.cache_write_tokens : 0;
  const disjointInput = Math.max(0, input - cacheRead - cacheWrite);
  return {
    inputTokens: disjointInput,
    outputTokens: output ?? 0,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
    ...(typeof u.reasoning_tokens === 'number' ? { reasoningTokens: u.reasoning_tokens } : {}),
  };
}

/** Wrap a non-piped generator (the headless runTurn path) with the same turn
 *  lifecycle tap pipeTurn applies: turn boundaries + per-chunk projection.
 *  The final state maps onto the TurnEndReason vocabulary via
 *  {@link dshReasonFromFinalState}; a thrown generator maps to error/UNKNOWN. */
export async function* tapDshTurn<T>(gen: AsyncGenerator<any, T>, sid: string): AsyncGenerator<any, T> {
  let started = false;
  let reason: TurnEndReason = { kind: 'completed' };
  try {
    while (true) {
      const { value, done } = await gen.next();
      if (done) {
        reason = dshReasonFromFinalState(value);
        return value;
      }
      if (!started) {
        dshTurnStart(sid, String((value as { turn_id?: string })?.turn_id ?? ''));
        started = true;
      }
      if (value && typeof value === 'object' && !(value as { __park?: unknown }).__park) {
        dshSinkChunk(sid, value as IResponseMessage);
      }
      yield value;
    }
  } catch (e) {
    reason = { kind: 'error', error: { message: (e as Error)?.message ?? String(e), code: 'UNKNOWN' } };
    throw e;
  } finally {
    if (started) dshTurnEnd(sid, reason);
  }
}
