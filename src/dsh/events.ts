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
 *  plus the tool executions it requested): the step's assistant/message —
 *  carrying the step's text/reasoning AND its tool-call blocks — is flushed
 *  with the assistant/chunk seqs as sourceEventSeqs, then each tool/call
 *  logs, then each tool/result cites its call's seq. Because the wire's
 *  running tool_call frames arrive DURING the model stream, the calls they
 *  announce buffer until the first completed frame proves the step ended. */
import type { Session } from '@deepseek-ai/dsh-session';
import { canonicalHeader } from '@deepseek-ai/dsh-session';
import {
  createMessage,
  type AssistantMessage,
  type CallId,
  type ContentBlock,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm';
import type { IResponseMessage, ThinkingData, FinishUsage, ContentData } from '../agents/wire.js';
import logger from '../utils/logger.js';
import { getDshSession, flushDshTwin, markTwinRunning } from './loop.js';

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

interface CallRecord {
  callId: string;
  name: string;
  /** Raw model-argument JSON (the tool/call contract). */
  argsJson: string;
  /** The tool/call event's seq — cited by the paired result's sources. */
  callSeq?: number;
  /** The tool/result has been appended (or synthesized at turn end). */
  done: boolean;
}

interface TurnState {
  turn: number;
  step: number;
  stepOpen: boolean;
  text: string;
  reasoning: string;
  /** Whether this step's assistant/message has been flushed yet. */
  flushed: boolean;
  /** assistant/chunk seqs since this step opened — the message's sources. */
  chunkSeqs: number[];
  /** This step's tool calls in model order, announced by running frames. */
  calls: CallRecord[];
  /** Whether the step's tool/call events have been logged. */
  callsLogged: boolean;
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
const callRecords = new Map<string, Map<string, CallRecord>>();

function callRecord(sid: string): Map<string, CallRecord> {
  let m = callRecords.get(sid);
  if (!m) {
    m = new Map();
    callRecords.set(sid, m);
  }
  return m;
}

/** Append one event and return its seq (`undefined` when the append failed —
 *  contained; a result whose call seq is lost simply cites no sources). */
function append(
  session: Session,
  type: string,
  data: unknown,
  opts?: { surfaceOp: 'append'; sourceEventSeqs?: number[] }
): number | undefined {
  try {
    const surface = opts?.surfaceOp
      ? { surfaceOp: opts.surfaceOp, ...(opts.sourceEventSeqs ? { sourceEventSeqs: opts.sourceEventSeqs } : {}) }
      : undefined;
    if (surface)
      {return (session as unknown as { append(t: string, d: unknown, s: unknown): { seq: number } }).append(
        type,
        data,
        surface
      )?.seq;}
    return (session as unknown as { append(t: string, d: unknown): { seq: number } }).append(type, data)?.seq;
  } catch (e) {
    log.warn({ err: (e as Error)?.message, type }, 'dsh session append failed');
    return undefined;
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

interface ProvInfo {
  provider: string;
  model: string;
  contextWindow?: number;
}

const provenanceBySid = new Map<string, ProvInfo>();
const DEFAULT_PROVENANCE = { provider: 'lucky', model: 'lucky-agent' };

function provenanceFor(sid: string): ProvInfo {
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
      provenanceBySid.set(sid, {
        provider: cfg?.provider ?? DEFAULT_PROVENANCE.provider,
        model: bare,
        ...(cfg?.model.contextWindow ? { contextWindow: cfg.model.contextWindow } : {}),
      });
    } catch (e) {
      log.debug({ err: (e as Error)?.message, sid }, 'provenance refresh failed');
    }
  })();
}

// ── request records ──
// Upstream logs the model call's request/header once per agent lifetime
// (`initial` on a fresh log, `resume` over a restored baseline) and again only
// when the header changes (`change`), plus request/context whenever the
// recorded route differs — both positionally inside the step that made the
// call. The trajectory view is request-centric: it resolves step headers from
// these records, so every step must carry them.

/** Per-process "this loop instance already logged a request header" flags —
 *  upstream's requestHeaderLogged rides the agent instance, so a twin
 *  surviving across turns logs once and a re-created twin logs again. */
const headerLogged = new Set<string>();

/** Log the request/header + request/context pair for the model call about to
 *  open this step — upstream appends both right before dispatch. Contained:
 *  a fold/append failure logs and leaves the step without records. */
function logRequestEvents(session: Session): void {
  try {
    const sid = session.header.id as string;
    const prov = provenanceFor(sid);
    // Skip while the async refresh hasn't landed — the placeholder ids are an
    // invention and would stick in the log as the baseline for change checks.
    if (prov === DEFAULT_PROVENANCE) return;
    const { provider, model, contextWindow } = prov;
    const header = canonicalHeader({ config: { provider, model } });
    let last: { data?: { header?: { config?: { provider?: string; model?: string } } } } | undefined;
    for (let i = session.events.length - 1; i >= 0; i--) {
      if ((session.events[i] as { type: string }).type === 'request/header') {
        last = session.events[i] as typeof last;
        break;
      }
    }
    if (!headerLogged.has(sid)) {
      headerLogged.add(sid);
      append(session, 'request/header', { header, reason: last ? 'resume' : 'initial' });
      append(session, 'request/context', { provider, model, ...(contextWindow ? { contextWindow } : {}) });
      return;
    }
    const prev = last?.data?.header?.config;
    if (!prev || prev.provider !== provider || prev.model !== model) {
      append(session, 'request/header', { header, reason: 'change' });
      append(session, 'request/context', { provider, model, ...(contextWindow ? { contextWindow } : {}) });
    }
  } catch (e) {
    log.debug({ err: (e as Error)?.message }, 'request record skipped');
  }
}

/** User message awaiting its turn — runMessage records the message BEFORE the
 *  stream starts, but dsh-native order places it INSIDE the turn (after
 *  step/start, before the first assistant chunk; upstream agent.ts appends it
 *  right after step/start). Stashed here and flushed by dshTurnStart. */
const pendingUser = new Map<string, string>();

/** Drop every per-sid projection state entry (twin teardown path — a later
 *  twin for the same id must re-log its request header, not inherit flags). */
export function disposeDshProjection(sid: string): void {
  pendingUser.delete(sid);
  turns.delete(sid);
  callRecord(sid).clear();
  provenanceBySid.delete(sid);
  headerLogged.delete(sid);
}

/** Open a turn (and its first step) in the dsh log. Called by the pipe before the first chunk. */
export function dshTurnStart(sid: string, turnId: string): void {
  const session = getDshSession(sid);
  if (!session) return;
  const turn = session.events.filter((e) => e.type === 'turn/start').length + 1;
  turns.set(sid, {
    turn,
    step: 1,
    stepOpen: true,
    text: '',
    reasoning: '',
    flushed: false,
    chunkSeqs: [],
    calls: [],
    callsLogged: false,
    sawTools: false,
  });
  refreshProvenance(sid);
  markTwinRunning(sid, true);
  append(session, 'turn/start', { turn });
  append(session, 'step/start', { turn, step: 1 });
  // The turn's user message rides inside step 1 (native order) — runMessage
  // stashed it before the stream existed.
  const pending = pendingUser.get(sid);
  if (pending !== undefined) {
    pendingUser.delete(sid);
    appendUserMessage(session, pending);
  }
  logRequestEvents(session);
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
  logStepCalls(session, st);
  closeStep(session, st);
  st.step += 1;
  st.stepOpen = true;
  st.flushed = false;
  st.calls = [];
  st.callsLogged = false;
  st.chunkSeqs = [];
  append(session, 'step/start', { turn: st.turn, step: st.step });
  logRequestEvents(session);
}

/** Flush the accumulated assistant message for this step (content blocks +
 *  usage). The message carries the step's tool-call blocks alongside its
 *  text/reasoning (upstream assembles the same content) and cites the step's
 *  chunk seqs. `force` writes a tool-call-only or interrupted message so a
 *  step without streamed text still carries its assistant node;
 *  `interrupted` marks a turn cancelled mid-stream (upstream parity). */
function flushAssistant(session: Session, st: TurnState, usage?: TokenUsage, force = false, interrupted = false): void {
  if (st.flushed) return;
  const blocks: ContentBlock[] = [];
  if (st.reasoning) blocks.push({ type: 'reasoning', text: st.reasoning });
  if (st.text) blocks.push({ type: 'text', text: st.text });
  for (const c of st.calls)
    {blocks.push({ type: 'tool-call', id: c.callId as CallId, name: c.name, arguments: c.argsJson });}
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
    {
      turn: st.turn,
      step: st.step,
      message,
      ...(usage ? { usage } : {}),
      ...(interrupted ? { interrupted: true as const } : {}),
    },
    { surfaceOp: 'append', sourceEventSeqs: st.chunkSeqs.filter((s) => s >= 0) }
  );
  st.text = '';
  st.reasoning = '';
  st.flushed = true;
}

/** Log the step's buffered tool/call events — the assistant/message lands
 *  first (upstream order: the message that requested the calls precedes
 *  them), then one call per buffered record, model order. */
function logStepCalls(session: Session, st: TurnState): void {
  if (st.callsLogged) return;
  if (!st.flushed) flushAssistant(session, st, undefined, true);
  for (const c of st.calls) {
    if (c.callSeq === undefined)
      {c.callSeq = append(session, 'tool/call', {
        turn: st.turn,
        step: st.step,
        callId: c.callId as CallId,
        name: c.name,
        arguments: c.argsJson,
      });}
  }
  st.callsLogged = true;
}

/** Close a turn in the dsh log. Called by the pipe on completion / park / abort. */
export function dshTurnEnd(sid: string, reason: TurnEndReason): void {
  const session = getDshSession(sid);
  const st = turns.get(sid);
  if (!session || !st) return;
  try {
    const aborted = reason.kind === 'aborted';
    // An abort with streamed-but-unflushed content finalizes the prefix as an
    // interrupted message (upstream parity: only when content exists).
    if (!st.flushed) {
      const hasContent = !!(st.text || st.reasoning || st.calls.length > 0);
      if (hasContent) flushAssistant(session, st, undefined, true, aborted);
    }
    logStepCalls(session, st);
    // Synthetic results for calls whose completion frame never arrived
    // (aborted / budget-exhausted turn) — upstream's appendSkippedToolCall
    // parity: every tool/call keeps its paired tool/result.
    for (const rec of st.calls) {
      if (rec.done) continue;
      appendToolResult(session, st, rec, 'Error: tool call aborted before dispatch', true, 'ABORTED_BEFORE_DISPATCH');
      rec.done = true;
    }
    flushAssistant(session, st);
    closeStep(session, st);
    append(session, 'turn/end', { turn: st.turn, reason });
  } finally {
    turns.delete(sid);
    markTwinRunning(sid, false);
    // Durability: the checkpoint policy's listeners only fire inside the
    // upstream AgentLoop, so lucky-engine turns must flush their own twin.
    flushDshTwin(sid);
  }
}

/** Append one tool/result surface event linked to its tool/call. */
function appendToolResult(
  session: Session,
  st: TurnState,
  rec: CallRecord,
  text: string,
  failed: boolean,
  code?: string
): void {
  const message = createMessage({
    role: 'user',
    content: [
      { type: 'tool-result', toolCallId: rec.callId as CallId, isError: failed, content: [{ type: 'text', text }] },
    ],
    source: { kind: 'tool', callId: rec.callId as CallId },
  });
  append(
    session,
    'tool/result',
    {
      turn: st.turn,
      step: st.step,
      message,
      ...(failed ? { error: { name: rec.name, code: code ?? 'TOOL_ERROR' } } : {}),
    },
    {
      surfaceOp: 'append',
      ...(rec.callSeq !== undefined ? { sourceEventSeqs: [rec.callSeq] } : {}),
    }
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
  // Pre-warm the provenance chain here: the resolve takes ~2s (imports +
  // config + providers), and dshTurnStart's logRequestEvents skips while it
  // is unsettled — warming at message-arrival time (LLM connect happens in
  // between) lets the request records land at their native position, ahead
  // of the first streamed chunk.
  refreshProvenance(sid);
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
    // Retry the step-opening request/header pair here: turn 1's provenance
    // refresh is async and usually lands between dshTurnStart and the first
    // streamed chunk — this is the last position still ahead of the chunks.
    if (frame.type === 'text' || frame.type === 'content' || frame.type === 'thinking') logRequestEvents(session);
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
        st.chunkSeqs.push(
          append(session, 'assistant/chunk', {
            turn: st.turn,
            step: st.step,
            chunk: { type: 'text-delta', index: 0, text: delta },
          }) ?? -1
        );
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
        st.chunkSeqs.push(
          append(session, 'assistant/chunk', {
            turn: st.turn,
            step: st.step,
            chunk: { type: 'reasoning-delta', index: 0, text: d.content },
          }) ?? -1
        );
        return;
      }
      case 'tool_call': {
        const d = frame.data as ToolCallFrameData;
        if (!d?.call_id) return;
        if (st.sawTools) {
          nextStep(session, st);
          st.sawTools = false;
        }
        // First sighting: buffer the call (args the model produced). The
        // record is shared with the per-session map so a park/resume — which
        // re-drives completion frames into a NEW turn state — sees the same
        // done flag and never double-logs a call.
        const records = callRecord(sid);
        let rec = records.get(d.call_id);
        if (!rec) {
          const argsJson =
            typeof d.raw_args === 'string' && d.raw_args ? d.raw_args : JSON.stringify(d.input ?? d.args ?? {});
          rec = { callId: d.call_id, name: d.name, argsJson, done: false };
          records.set(d.call_id, rec);
        }
        if (!st.calls.includes(rec)) st.calls.push(rec);
        if ((d.status === 'completed' || d.status === 'error') && !rec.done) {
          const failed = d.status === 'error';
          const text = failed ? (d.error ?? 'tool failed') : (d.output ?? '');
          logStepCalls(session, st);
          appendToolResult(session, st, rec, text, failed);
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
