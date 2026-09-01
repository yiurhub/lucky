/** callModel: streaming + non-streaming variants + post-response finalize. */
import crypto from 'crypto';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { recordPromptTokens } from '../core/compression-state.js';
import { writeUsageRow } from '../checkpoint/index.js';
import { computeCallCost } from '@/services/usage/cost.js';
import { computeApprovalDiff } from '../graph/approval.js';
import { repairMessageSequence } from '../core/message-filter.js';
import type { AgentStateType, GraphError, ToolApproval } from '../core/state.js';
import type { StreamChunk } from '../coordinator/types.js';
import type {
  IResponseMessage,
  ContentData,
  FinishUsage,
  ThinkingData,
  TipsData,
  ToolGroupItem,
  ToolGroupItemStatus,
} from '../wire.js';
import type { LoopContext, TurnOptions } from './types.js';
import { classifyApiError, isAuthReason } from './error-classifier.js';
import {
  breakerBeforeInvoke,
  breakerSuccess,
  breakerRateLimit,
  breakerExhausted,
  CircuitBreakerOpen,
  isRateLimit,
  isRetryable,
  retryDelay,
  MAX_RETRIES,
  MAX_529_RETRIES,
  LLM_TIMEOUT_MS,
  sleep,
} from './breaker.js';
import { preparePayload } from './payload.js';
import { buildToolSet } from './tools.js';
import { buildPendingApprovals } from './approvals.js';
import { newCaptureHolder, runInCapture, type RawUsage } from './raw-usage-capture.js';
import logger from '@/utils/logger.js';

const log = logger('loop');

export interface CallModelResult {
  ok: boolean;
  response?: BaseMessage;
  pendingApprovals?: ToolApproval[];
  acceptEdits?: boolean;
  orphanRemovals?: BaseMessage[];
  /** Overflow / moderation / breaker short-circuits: */
  needsCompaction?: boolean;
  done?: boolean;
  errors?: GraphError[];
  /** Failover trigger class (hermes `_fallback_chain` parity). The turn loop
   *  retries the NEXT model in the chain when set and the chain has room;
   *  only a chain-exhausted result becomes terminal. */
  fallback?: 'auth' | 'ratelimit' | 'overflow' | 'breaker';
  /** Provider-reported input tokens of the failing attempt (overflow path). */
  inputTokens?: number;
  /** Usage for this LLM call — surfaced in the turn's finish frame (the
   *  cache/reasoning split rides along when the provider reported it). */
  usage?: FinishUsage;
}

/** CC `API_ERROR_MESSAGE_PREFIX` parity (errors.ts:54). All user-visible API
 *  errors use this prefix, NOT "LLM failed:" — matching CC's format so the
 *  agent's error surfaces read identically to CC. */
const API_ERROR = 'API Error';

/** Helper to build IResponseMessage frames. */
function buildFrame(
  type: string,
  data: unknown,
  msgId: string,
  conversationId: string,
  turnId?: string
): IResponseMessage {
  return { type, data, msg_id: msgId, conversation_id: conversationId, turn_id: turnId };
}

/** Reasoning-flavoured block type markers. dsh-llm-pi-ai folds every one of
 *  these into a single `reasoning` block regardless of the field carrying the
 *  text — `thinking` (Anthropic + GLM z.ai), `reasoning` (OpenRouter),
 *  `reasoning_content` (OpenAI-compat gateways). */
const THINKING_BLOCK_TYPES = new Set(['thinking', 'reasoning', 'reasoning_content']);
/** Drop-warned block types, warned once per process (a stream can repeat them). */
const unprojectedWarned = new Set<string>();

/** Classify one streamed assistant content block into a wire frame kind.
 *  Type marker wins over field name: a thinking-marked block projects its
 *  payload whichever field carries it (thinking/reasoning/reasoning_content/
 *  content/text) and never the body; blocks with no reasoning marker and no
 *  text payload (redacted_thinking, compaction, tool-shaped) are dropped with
 *  a warn instead of falling into content. */
export function projectContentBlock(b: any): { kind: 'thinking' | 'content' | 'drop'; text: string } {
  const reasoningField =
    typeof b?.reasoning === 'string'
      ? 'reasoning'
      : typeof b?.reasoning_content === 'string'
        ? 'reasoning_content'
        : '';
  if (THINKING_BLOCK_TYPES.has(b?.type) || reasoningField) {
    // First NON-EMPTY payload wins — a present-but-empty field (the signature
    // tail block carries `thinking: ''`-shaped empties) must not shadow a
    // payload sitting in a later field.
    const text =
      (typeof b.thinking === 'string' && b.thinking) ||
      (reasoningField && b[reasoningField]) ||
      (typeof b.content === 'string' && b.content) ||
      (typeof b.text === 'string' && b.text) ||
      '';
    return { kind: 'thinking', text: text ?? '' };
  }
  if (b?.type === 'text' || typeof b?.text === 'string') {
    const text = (typeof b.text === 'string' && b.text) || (typeof b.content === 'string' && b.content) || '';
    return { kind: 'content', text };
  }
  const t = String(b?.type ?? '?');
  if (!unprojectedWarned.has(t)) {
    unprojectedWarned.add(t);
    log.warn({ blockType: t }, 'assistant content block has no body projection — dropped');
  }
  return { kind: 'drop', text: '' };
}

/** One-line summary of a tool call's parameters. */
function buildParamSummary(input: Record<string, unknown>): string {
  const keys = Object.keys(input);
  if (keys.length === 0) return '';
  const first = keys[0];
  const v = input[first];
  if (typeof v === 'string') return v.slice(0, 100);
  if (typeof v === 'number' || typeof v === 'boolean') return `${first}=${v}`;
  return JSON.stringify(v).slice(0, 100);
}

export function callModelError(e: any, sessionId?: string): CallModelResult {
  if (e?.name === 'CircuitBreakerOpen') {
    return {
      ok: false,
      done: true,
      fallback: 'breaker',
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: Temporarily unavailable (circuit breaker open)`,
          timestamp: Date.now(),
        },
      ],
    };
  }
  const c = classifyApiError(e);
  const ts = Date.now();
  if (c.shouldCompress) {
    log.warn({ sessionId, reason: c.reason }, `${c.reason} — routing to compact`);
    return {
      ok: false,
      needsCompaction: true,
      fallback: 'overflow',
      errors: [{ node: 'callModel', message: `${API_ERROR}: ${c.reason} — compacting`, timestamp: ts }],
    };
  }
  // CC errors.ts parity — each message uses the "API Error:" prefix + the
  // specific CC message pattern for that error class.
  if (c.reason === 'content_policy_blocked') {
    // CC surfaces the provider's content-filter body verbatim (no custom text).
    return {
      ok: false,
      done: true,
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: ${c.message || 'Content policy violation'}`,
          timestamp: ts,
          code: 'moderation',
        },
      ],
    };
  }
  if (c.reason === 'billing') {
    // CC CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE (errors.ts:154).
    return {
      ok: false,
      done: true,
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: Credit balance is too low`,
          timestamp: ts,
          code: 'insufficient_balance',
        },
      ],
    };
  }
  if (c.reason === 'ssl_cert_verification') {
    return {
      ok: false,
      done: true,
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: TLS certificate verification failed — check your proxy/CA certificate`,
          timestamp: ts,
          code: 'ssl_cert',
        },
      ],
    };
  }
  if (isAuthReason(c.reason)) {
    // CC errors.ts:165 — "Authentication error · This may be a temporary
    // network issue, please try again".
    return {
      ok: false,
      done: true,
      fallback: 'auth',
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: Authentication error · This may be a temporary network issue, please try again`,
          timestamp: ts,
        },
      ],
    };
  }
  if (c.reason === 'model_not_found') {
    // CC errors.ts:896-897 — "Run /model to pick a different model".
    return {
      ok: false,
      done: true,
      fallback: 'auth',
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: Model not available. Run /model to pick a different model.`,
          timestamp: ts,
        },
      ],
    };
  }
  if (c.shouldFallback && (c.reason === 'rate_limit' || c.reason === 'upstream_rate_limit')) {
    // CC errors.ts:555 — "Request rejected (429) · this may be a temporary
    // capacity issue".
    return {
      ok: false,
      done: true,
      fallback: 'ratelimit',
      errors: [
        {
          node: 'callModel',
          message: `${API_ERROR}: Request rejected (429) · ${c.message || 'this may be a temporary capacity issue'}`,
          timestamp: ts,
        },
      ],
    };
  }
  return {
    ok: false,
    done: true,
    errors: [{ node: 'callModel', message: `${API_ERROR}: ${c.message}`, timestamp: ts }],
  };
}

/** Streaming callModel: drives `llm.stream()` directly and emits the same
 *  `StreamChunk` variants the graph's streamMode used to derive. Retry /
 *  timeout / circuit-breaker wrap the stream creation; `retry` chunks ride
 *  the `onChunk` side-channel. */
export async function* callModelStream(
  state: AgentStateType,
  ctx: LoopContext,
  opts: TurnOptions
): AsyncGenerator<StreamChunk, CallModelResult> {
  // Per-model breaker bucket — one provider's 429s must not short-circuit
  // turns on other models (zhipu down ≠ ollama down).
  const breakerKey = String(ctx.llmStream?.model ?? ctx.llmNostream?.model ?? state.sessionId ?? 'default');
  const prepared = await preparePayload(state, ctx);
  if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) {
    log.info(
      { sessionId: state.sessionId, inputTokens: prepared.inputTokens },
      'proactive compaction: next call would overflow'
    );
    return {
      ok: false,
      needsCompaction: true,
      fallback: 'overflow',
      inputTokens: prepared.inputTokens,
      orphanRemovals: prepared.orphanRemovals,
    };
  }
  const llmWithTools = ctx.llmStream.bindTools(await buildToolSet(opts));
  const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));

  const toolAcc = new Map<number, { id?: string; name?: string; argsStr?: string }>();
  const emittedToolIds = new Set<string>();
  let lastAiId: string | null = null;
  const thinkingFor: string | null = null;
  let acc: AIMessageChunk | undefined;
  // Frames actually yielded this attempt — the empty-stream guard below keys
  // on this, not on acc's shape (concat keeps only the last reasoning_content
  // fragment, so acc can look empty after a reasoning-only stream).
  let frameCount = 0;
  let lastErr: Error | null = null;
  const sid = state.sessionId;
  const turnMsgId = crypto.randomUUID();

  breakerBeforeInvoke(breakerKey);
  let callStart = 0;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    callStart = Date.now();
    frameCount = 0;
    try {
      // Usage capture: the fetch tap (installed on the Anthropic client in
      // factory/llm.ts) reads the holder from the ALS scope active during
      // stream creation — AsyncGeneratorWithSetup eagerly advances the
      // generator, so the one `fetch` call lands inside this runInCapture.
      const holder = newCaptureHolder();
      const stream = await runInCapture(holder, () =>
        llmWithTools.stream(payload, { timeout: LLM_TIMEOUT_MS, signal: opts.signal })
      );
      // Stale-stream watchdog (Hermes _check_stale_giveup parity): a gap with
      // no chunk longer than staleMs aborts the call. Reasoning models get a
      // higher floor (long thinking phases legitimately pause the stream).
      const staleMs = isReasoningModel(ctx.llmStream?.model) ? STALE_REASONING_MS : STALE_DEFAULT_MS;
      const guarded = staleGuard((stream as any)[Symbol.asyncIterator](), staleMs, opts.signal, () =>
        resetStaleStreak(breakerKey)
      );
      for await (const chunk of guarded) {
        if (opts.signal?.aborted) return { ok: false, done: true };
        acc = acc ? acc.concat(chunk as AIMessageChunk) : (chunk as AIMessageChunk);
        const msg = chunk as any;
        // Update the anchor for content/thinking frames; no separate message_start frame.
        if (msg.id && msg.id !== lastAiId) {
          lastAiId = msg.id;
        }
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        if (typeof msg.content === 'string' && msg.content.length > 0) {
          const data: ContentData = msg.content;
          frameCount++;
          yield buildFrame('content', data, lastAiId || turnMsgId, sid) as StreamChunk;
        }
        for (const b of blocks) {
          const { kind, text } = projectContentBlock(b);
          if (!text) continue;
          frameCount++;
          if (kind === 'thinking') {
            const data: ThinkingData = { content: text, status: 'thinking' };
            yield buildFrame('thinking', data, lastAiId || turnMsgId, sid) as StreamChunk;
          } else if (kind === 'content') {
            const data: ContentData = text;
            yield buildFrame('content', data, lastAiId || turnMsgId, sid) as StreamChunk;
          }
        }
        const ak = msg.additional_kwargs ?? {};
        const rk =
          typeof ak.reasoning_content === 'string'
            ? ak.reasoning_content
            : typeof ak.reasoning === 'string'
              ? ak.reasoning
              : '';
        if (rk) {
          const data: ThinkingData = { content: rk, status: 'thinking' };
          frameCount++;
          yield buildFrame('thinking', data, lastAiId || turnMsgId, sid) as StreamChunk;
        }
        const tcc = msg.tool_call_chunks;
        if (Array.isArray(tcc)) {
          for (const tc of tcc) {
            const idx = tc.index ?? 0;
            const a = toolAcc.get(idx) || {};
            if (tc.id) a.id = tc.id;
            if (tc.name) a.name = tc.name;
            if (tc.args) a.argsStr = (a.argsStr ?? '') + String(tc.args ?? '');
            toolAcc.set(idx, a);
          }
          for (const [_idx, a] of toolAcc) {
            if (!a.name || !a.argsStr) continue;
            const tcId = a.id || `tool_${_idx}`;
            if (emittedToolIds.has(tcId)) continue;
            try {
              const input = JSON.parse(a.argsStr);
              if (typeof input !== 'object' || !input || Object.keys(input).length === 0) continue;
              emittedToolIds.add(tcId);
              // Add to toolState and emit a per-tool `tool_call` frame.
              // The reloaded transcript maps every tool to the same shape,
              // so the live list groups into the "View Steps" summary.
              if (opts.toolState) {
                const item: ToolGroupItem = {
                  call_id: tcId,
                  name: a.name,
                  description: a.argsStr || buildParamSummary(input),
                  render_output_as_markdown: true,
                  status: 'Executing' as ToolGroupItemStatus,
                };
                opts.toolState.set(tcId, item);
                frameCount++;
                yield buildFrame(
                  'tool_call',
                  {
                    call_id: tcId,
                    name: a.name,
                    // Raw model-argument JSON (the dsh tool/call contract rides
                    // on this; the frontend renders `input`).
                    raw_args: a.argsStr,
                    args: input,
                    input,
                    description: item.description,
                    status: 'running',
                  },
                  lastAiId || turnMsgId,
                  sid
                ) as StreamChunk;
              }
            } catch {
              /* args fragment incomplete */
            }
          }
        }
      }
      breakerSuccess(breakerKey);
      // Empty-stream guard: a gateway can hand back 200 + an SSE stream that
      // ends without a single usable event. Finalizing that as ok would ship a
      // blank bubble (start/finish with zero content), so treat a frame-less
      // stream like any other transient failure — the message text hits the
      // classifier's EMPTY_PROVIDER_RESPONSE_PATTERNS → retryable timeout.
      if (frameCount === 0) {
        throw new Error('provider returned an empty response stream');
      }
      // Drain the SSE usage parser (the teed branch) before reading the raw
      // usage it captured — the parser runs concurrently with the stream loop.
      await holder.settled;
      const latencyMs = Date.now() - callStart;
      const response = finalizeResponse(acc);
      return await finalizeCallModel(state, ctx, response, prepared, opts, latencyMs, holder.usage);
    } catch (e: any) {
      lastErr = e;
      // User-initiated abort (client disconnect / new message supersedes the
      // turn) is not an error — surface it as a clean done so the transcript
      // doesn't accumulate a bogus "LLM failed: aborted" entry.
      if (opts.signal?.aborted || e.name === 'AbortError') return { ok: false, done: true };
      // Stale-stream giveup: a tripped stale streak rewrites the error so the
      // classifier's "consecutive stale attempts" branch fires → non-retryable
      // + shouldFallback (immediate failover instead of burning retries).
      if (e instanceof StaleStreamError && bumpStaleStreak(breakerKey)) {
        // Hermes `_check_stale_giveup` verbatim message (chat_completion_helpers.py) —
        // the classifier matches "consecutive stale attempts" + "aborting this call".
        const n = staleStreak.get(breakerKey) ?? STALE_GIVEUP_THRESHOLD;
        const giveup = new Error(
          `Provider has been unresponsive (no response received) for ${n} consecutive stale attempts — aborting this call to avoid an indefinite stall. Switch models or start a new session, then retry.`
        );
        giveup.name = 'RuntimeError';
        writeFailedCallUsage(state, ctx, giveup, Date.now() - callStart);
        return callModelError(giveup, state.sessionId);
      }
      if (!isRetryable(e)) {
        writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
        return callModelError(e, state.sessionId);
      }
      // CC MAX_529_RETRIES parity (withRetry.ts:54): 529/overloaded caps at 3
      // retries, not 10 — each retry during a capacity cascade is 3-10x
      // gateway amplification.
      const retryReason = classifyApiError(e).reason;
      if ((retryReason === 'overloaded' || retryReason === 'server_error') && attempt >= MAX_529_RETRIES) {
        writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
        return callModelError(e, state.sessionId);
      }
      const delay = retryDelay(e, attempt);
      if (isRateLimit(e)) {
        if (breakerRateLimit(breakerKey, e))
          {return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);}
      }
      if (attempt < MAX_RETRIES - 1) {
        const data: TipsData = { content: `Retrying (${attempt + 1}/${MAX_RETRIES})…`, type: 'warning' };
        opts.onChunk?.(buildFrame('tips', data, turnMsgId, state.sessionId) as StreamChunk);
        await sleep(delay);
      }
    }
  }
  breakerExhausted(breakerKey, lastErr);
  writeFailedCallUsage(state, ctx, lastErr, Date.now() - callStart);
  return classifyRetryExhausted(lastErr, state.sessionId, 'LLM stream failed');
}

/** Retry-exhausted terminal: a rate-limit storm becomes a failover trigger
 *  (hermes: rate-limited → `_try_activate_fallback`). Auth failures reach
 *  `callModelError`'s auth branch the same way — also a failover trigger. */
function classifyRetryExhausted(
  lastErr: Error | null,
  sessionId: string | undefined,
  fallbackText: string
): CallModelResult {
  if (lastErr && isRateLimit(lastErr)) {
    return {
      ok: false,
      done: true,
      fallback: 'ratelimit',
      errors: [{ node: 'callModel', message: `LLM failed: ${lastErr.message}`, timestamp: Date.now() }],
    };
  }
  return callModelError(lastErr ?? new Error(fallbackText), sessionId);
}

/** Stale-stream watchdog (Hermes `_check_stale_giveup` / `chat_completion_helpers.py:302-346`
 *  parity). Replaces the fixed 120s overall timeout with a no-chunk watchdog:
 *  if the stream produces no chunk within `staleMs`, the call is "stale" and
 *  aborted → classified as timeout → retry / failover. Reasoning models get a
 *  higher floor (multi-minute thinking phases legitimately pause the stream).
 *  Five consecutive stale fires the cross-call stale circuit breaker — the
 *  error carries the "consecutive stale attempts" text the classifier maps to
 *  a non-retryable + shouldFallback timeout (immediate failover). */
const STALE_DEFAULT_MS = 90_000;
const STALE_REASONING_MS = 180_000;
/** Hermes `HERMES_STREAM_STALE_GIVEUP` parity — consecutive stale streams
 *  before the cross-call circuit breaker aborts. Env-overridable. */
const STALE_GIVEUP_THRESHOLD = (() => {
  const v = parseInt(process.env.HERMES_STREAM_STALE_GIVEUP ?? '', 10);
  return Number.isFinite(v) && v > 0 ? v : 5;
})();
const staleStreak = new Map<string, number>();

class StaleStreamError extends Error {
  constructor(ms: number) {
    super(`stream stale — no chunk for ${Math.round(ms / 1000)}s`);
    this.name = 'StaleStreamError';
  }
}

function isReasoningModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  const m = modelId.toLowerCase();
  return /o1|o3|o4|reasoning|think|deepseek-r|r1|qwq|deepresearch|grok-4|m2|max/.test(m);
}

/** Wrap an async iterator so a gap longer than `staleMs` between chunks aborts
 *  the stream with StaleStreamError. Aborts cleanly on the caller's signal. */
async function* staleGuard<T>(
  iter: AsyncIterator<T>,
  staleMs: number,
  signal: AbortSignal | undefined,
  onChunk: () => void
): AsyncGenerator<T> {
  let last = Date.now();
  while (true) {
    if (signal?.aborted) return;
    const remaining = Math.max(5_000, staleMs - (Date.now() - last));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new StaleStreamError(remaining)), remaining);
    });
    try {
      const step = iter.next();
      const r = await Promise.race([step, timeout]);
      if (timer) clearTimeout(timer);
      if (r.done) return;
      last = Date.now();
      onChunk();
      yield r.value;
    } catch (e) {
      if (timer) clearTimeout(timer);
      throw e;
    }
  }
}

/** Record a stale fire on `breakerKey`; returns true when the cross-call stale
 *  circuit breaker trips (STALE_GIVEUP_THRESHOLD consecutive) — the caller
 *  then rewrites the error to carry the "consecutive stale attempts" text the
 *  classifier maps to non-retryable + shouldFallback. Resets on a clean chunk. */
function bumpStaleStreak(breakerKey: string): boolean {
  const n = (staleStreak.get(breakerKey) ?? 0) + 1;
  staleStreak.set(breakerKey, n);
  return n >= STALE_GIVEUP_THRESHOLD;
}
function resetStaleStreak(breakerKey: string): void {
  staleStreak.delete(breakerKey);
}

function extractFailureStatus(error: unknown): number {
  const e: any = error ?? {};
  const direct = e?.status ?? e?.statusCode ?? e?.response?.status ?? e?.response?.statusCode;
  if (typeof direct === 'number' && direct >= 400 && direct < 600) return direct;
  const m = String(e?.message ?? '').toLowerCase();
  if (/429|rate\s*limit|quota|over\s*limit|too\s*many\s*requests/i.test(m)) return 429;
  if (/401|unauthorized|invalid.*api.?key|api.?key.*invalid/i.test(m)) return 401;
  if (/403|forbidden/i.test(m)) return 403;
  if (/413|payload.*too\s*large|request.*too\s*large/i.test(m)) return 413;
  if (/400|bad\s*request|invalid\s*request/i.test(m)) return 400;
  if (/502|503|504|overloaded|upstream|server\s*error|unavailable|temporarily|maintenance/i.test(m)) return 503;
  if (/timeout|timed\s*out|etimedout|socket\s*hang|econn/i.test(m)) return 504;
  if (/context|prompt.*long|token.*limit|maximum\s*context/i.test(m)) return 400;
  return 500;
}

/** Record a FAILED LLM call in the global usage store (statusCode != 200).
 *  Success rows come from `finalizeCallModel`; this covers the error paths so
 *  /provider-stats successRate and /request-logs statusCode filters see real
 *  numbers. Tokens/cost are unknown on a failure — nulls. Best-effort. */
function writeFailedCallUsage(state: AgentStateType, ctx: LoopContext, error: unknown, latencyMs: number): void {
  try {
    const modelName = ctx.llmStream?.model ?? ctx.llmNostream?.model ?? null;
    const now = Date.now();
    writeUsageRow(state.sessionId, {
      messageId: `err_${now}_${Math.random().toString(36).slice(2, 8)}`,
      threadId: state.sessionId,
      createdAt: now,
      totalTokens: null,
      inputTokens: null,
      outputTokens: null,
      cacheRead: null,
      cacheWrite: null,
      reasoningTokens: null,
      model: typeof modelName === 'string' && modelName ? modelName : null,
      provider: modelName ? (getEffectiveModelConfig(modelName)?.provider ?? null) : null,
      latencyMs,
      statusCode: extractFailureStatus(error),
      inputTokenSemantics: null,
      inputCostUsd: null,
      outputCostUsd: null,
      cacheReadCostUsd: null,
      cacheWriteCostUsd: null,
      totalCostUsd: null,
      task: 'main',
    });
  } catch {
    /* audit-only — a failed usage write must never break a turn */
  }
}

/** Non-streaming callModel: same payload + retry, single `invoke`. Used by
 *  the non-stream turn driver. */
export async function callModelInvoke(
  state: AgentStateType,
  ctx: LoopContext,
  opts: TurnOptions
): Promise<CallModelResult> {
  const prepared = await preparePayload(state, ctx);
  if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) {
    return {
      ok: false,
      needsCompaction: true,
      fallback: 'overflow',
      inputTokens: prepared.inputTokens,
      orphanRemovals: prepared.orphanRemovals,
    };
  }
  const llmWithTools = ctx.llmNostream.bindTools(await buildToolSet(opts));
  const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));
  let lastErr: Error | null = null;
  const breakerKey = String(ctx.llmNostream?.model ?? ctx.llmStream?.model ?? state.sessionId ?? 'default');
  const turnMsgId = crypto.randomUUID();
  breakerBeforeInvoke(breakerKey);
  let callStart = 0;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    callStart = Date.now();
    try {
      const p = llmWithTools.invoke(payload, { timeout: LLM_TIMEOUT_MS, signal: opts.signal });
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1000}s`)), LLM_TIMEOUT_MS + 5000)
      );
      const response = await Promise.race([p, timeout]);
      const latencyMs = Date.now() - callStart;
      breakerSuccess(breakerKey);
      return await finalizeCallModel(state, ctx, response, prepared, opts, latencyMs);
    } catch (e: any) {
      lastErr = e;
      // User-initiated abort (client disconnect / new message supersedes the
      // turn) is not an error — surface it as a clean done so the transcript
      // doesn't accumulate a bogus "LLM failed: aborted" entry.
      if (opts.signal?.aborted || e.name === 'AbortError') return { ok: false, done: true };
      if (!isRetryable(e)) {
        writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
        return callModelError(e, state.sessionId);
      }
      // CC MAX_529_RETRIES parity (withRetry.ts:54): 529/overloaded caps at 3
      // retries, not 10 — each retry during a capacity cascade is 3-10x
      // gateway amplification.
      const retryReason = classifyApiError(e).reason;
      if ((retryReason === 'overloaded' || retryReason === 'server_error') && attempt >= MAX_529_RETRIES) {
        writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
        return callModelError(e, state.sessionId);
      }
      const delay = retryDelay(e, attempt);
      if (isRateLimit(e)) {
        if (breakerRateLimit(breakerKey, e))
          {return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);}
      }
      if (attempt < MAX_RETRIES - 1) {
        const data: TipsData = { content: `Retrying (${attempt + 1}/${MAX_RETRIES})…`, type: 'warning' };
        opts.onChunk?.(buildFrame('tips', data, turnMsgId, state.sessionId) as StreamChunk);
        await sleep(delay);
      }
    }
  }
  breakerExhausted(breakerKey, lastErr);
  writeFailedCallUsage(state, ctx, lastErr, Date.now() - callStart);
  return classifyRetryExhausted(lastErr, state.sessionId, 'LLM invoke failed');
}

/** Merge a streamed chunk chain into a concrete AIMessage with parsed
 *  tool_calls. Always rebuilt from `tool_call_chunks` (the raw streamed
 *  source) — NOT from langchain's aggregated `a.tool_calls`, which mints
 *  fresh uuids for ids the provider omitted. */
export function finalizeResponse(acc: AIMessageChunk | undefined): BaseMessage {
  if (!acc) return new AIMessage({ content: '' });
  const a = acc as any;
  const chunks = Array.isArray(a.tool_call_chunks) ? a.tool_call_chunks : [];
  let toolCalls: Array<{ id: string; name: string; args: any }> | undefined;
  if (chunks.length) {
    const byIdx = new Map<number, { id?: string; name?: string; argsStr?: string }>();
    for (const tc of chunks) {
      const idx = tc.index ?? 0;
      const e = byIdx.get(idx) || {};
      if (tc.id) e.id = tc.id;
      if (tc.name) e.name = tc.name;
      if (tc.args) e.argsStr = (e.argsStr ?? '') + String(tc.args ?? '');
      byIdx.set(idx, e);
    }
    toolCalls = [];
    for (const [idx, e] of byIdx) {
      let args: any = {};
      try {
        args = JSON.parse(e.argsStr ?? '{}');
      } catch {}
      toolCalls.push({ id: e.id ?? `tool_${idx}`, name: e.name ?? 'tool', args });
    }
  } else if (Array.isArray(a.tool_calls) && a.tool_calls.length) {
    toolCalls = a.tool_calls;
  }
  return new AIMessage({
    content: a.content,
    additional_kwargs: a.additional_kwargs,
    usage_metadata: a.usage_metadata,
    id: a.id,
    tool_calls: toolCalls,
  } as any);
}

/** Shared post-response work: stamp the wall-clock `createdAt`, record prompt
 *  tokens for compaction effectiveness tracking, write a per-call row to the
 *  global usage store (C2), build the approval gate. */
export async function finalizeCallModel(
  state: AgentStateType,
  _ctx: LoopContext,
  response: BaseMessage,
  prepared: PreparedPayload,
  opts: TurnOptions,
  latencyMs: number | null = null,
  rawUsage: RawUsage | null = null
): Promise<CallModelResult> {
  const raw = response as any;
  if (raw && typeof raw === 'object') {
    if (!raw.additional_kwargs || typeof raw.additional_kwargs !== 'object') raw.additional_kwargs = {};
    if (typeof raw.additional_kwargs.createdAt !== 'number') raw.additional_kwargs.createdAt = Date.now();
  }
  try {
    const usage = raw?.usage_metadata ?? {};
    // Token buckets. Raw wire capture (Anthropic streaming) when `rawUsage` is
    // present — LangChain's streaming usage_metadata zeroes input/cache for
    // Anthropic-compat providers, so the fetch tap recovers native usage from
    // the SSE (query/raw-usage-capture.ts → normalizeUsage, Hermes
    // normalize_usage parity). Stored `inputTokens` is TOTAL (fresh + cacheRead
    // + cacheWrite), preserving the convention every read path derives
    // 输入·未命中(fresh) = input − cacheRead − cacheWrite from.
    const norm = rawUsage ? normalizeUsage(rawUsage, 'anthropic-messages') : null;
    const inputTok: number | null = norm
      ? norm.inputTokens + norm.cacheRead + norm.cacheWrite
      : typeof usage.input_tokens === 'number'
        ? usage.input_tokens
        : null;
    const outputTok: number | null = norm
      ? norm.outputTokens
      : typeof usage.output_tokens === 'number'
        ? usage.output_tokens
        : null;
    const cacheRead: number | null = norm
      ? norm.cacheRead
      : typeof usage.input_token_details?.cache_read === 'number'
        ? usage.input_token_details.cache_read
        : null;
    const cacheWrite: number | null = norm
      ? norm.cacheWrite
      : typeof usage.input_token_details?.cache_creation === 'number'
        ? usage.input_token_details.cache_creation
        : null;
    const reasoningTokens: number | null = norm
      ? norm.reasoningTokens
      : typeof usage.output_token_details?.reasoning_tokens === 'number'
        ? usage.output_token_details.reasoning_tokens
        : typeof usage.output_token_details?.reasoning === 'number'
          ? usage.output_token_details.reasoning
          : null;
    const totalTok = norm
      ? (inputTok ?? 0) + (outputTok ?? 0)
      : typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : (inputTok ?? 0) + (outputTok ?? 0);
    const promptTokens =
      inputTok != null && inputTok > 0
        ? inputTok
        : typeof usage.total_tokens === 'number'
          ? Math.max(0, usage.total_tokens - (usage.output_tokens ?? 0))
          : 0;
    if (promptTokens > 0 && state.sessionId) {
      recordPromptTokens(state.sessionId, promptTokens, Math.floor(_ctx.contextWindow * 0.92), promptTokens);
    }
    // Per-call usage log — written now so cumulative usage is current before a
    // checkpoint prune (C2). message_id dedups via INSERT OR IGNORE; the
    // prune-time INSERT stays as backfill for legacy rows.
    const msgId = (response as any).id;
    if (state.sessionId && typeof msgId === 'string' && msgId) {
      // Model attribution: response_metadata.model_name is provider-specific —
      // OpenAI sets it from the API's `model` field, Anthropic only sets `model`.
      // Fall back to the actually-requested model on the LLM client so the
      // usage_log model/provider are never empty for provider/model stats.
      const requestedModel = _ctx.llmStream?.model ?? _ctx.llmNostream?.model ?? null;
      const modelName =
        raw?.response_metadata?.model_name ??
        raw?.response_metadata?.model ??
        (typeof requestedModel === 'string' && requestedModel ? requestedModel : null);
      // 输入·未命中(fresh) = total input − cacheRead − cacheWrite.
      const fresh =
        inputTok != null
          ? Math.max(0, inputTok - (cacheRead ?? 0) - (cacheWrite ?? 0))
          : Math.max(0, totalTok - (outputTok ?? 0));
      const provider = modelName ? (getEffectiveModelConfig(modelName)?.provider ?? null) : null;
      const costs = computeCallCost(modelName, fresh, outputTok ?? 0, cacheRead ?? 0, cacheWrite ?? 0);
      writeUsageRow(state.sessionId, {
        messageId: msgId,
        threadId: state.sessionId,
        createdAt: raw?.additional_kwargs?.createdAt ?? Date.now(),
        totalTokens: totalTok,
        inputTokens: inputTok,
        outputTokens: outputTok,
        cacheRead,
        cacheWrite,
        reasoningTokens,
        model: typeof modelName === 'string' && modelName ? modelName : null,
        provider,
        latencyMs,
        statusCode: 200,
        inputTokenSemantics: inputTok != null ? 1 : null,
        inputCostUsd: costs.inputCostUsd,
        outputCostUsd: costs.outputCostUsd,
        cacheReadCostUsd: costs.cacheReadCostUsd,
        cacheWriteCostUsd: costs.cacheWriteCostUsd,
        totalCostUsd: costs.totalCostUsd,
        task: 'main',
      });
    }
  } catch {}
  const pending = await buildPendingApprovals(response, !!opts.unattended);
  // Surface usage for the finish frame — totals plus the cache split and
  // reasoning when the provider reported them (the dsh projection folds
  // these into a disjoint TokenUsage).
  const usage = raw?.usage_metadata ?? {};
  const norm = rawUsage ? normalizeUsage(rawUsage, 'anthropic-messages') : null;
  const inputTok: number | null = norm
    ? norm.inputTokens + norm.cacheRead + norm.cacheWrite
    : typeof usage.input_tokens === 'number'
      ? usage.input_tokens
      : null;
  const outputTok: number | null = norm
    ? norm.outputTokens
    : typeof usage.output_tokens === 'number'
      ? usage.output_tokens
      : null;
  const cacheReadTok: number | undefined = norm
    ? norm.cacheRead
    : typeof usage.input_token_details?.cache_read === 'number'
      ? usage.input_token_details.cache_read
      : undefined;
  const cacheWriteTok: number | undefined = norm
    ? norm.cacheWrite
    : typeof usage.input_token_details?.cache_creation === 'number'
      ? usage.input_token_details.cache_creation
      : undefined;
  const reasoningTok: number | undefined = norm
    ? norm.reasoningTokens || undefined
    : typeof usage.output_token_details?.reasoning_tokens === 'number'
      ? usage.output_token_details.reasoning_tokens
      : undefined;
  return {
    ok: true,
    response,
    pendingApprovals: pending,
    acceptEdits: opts.mode === 'accept-edits',
    orphanRemovals: prepared.orphanRemovals,
    usage:
      inputTok != null && outputTok != null
        ? {
            input_tokens: inputTok,
            output_tokens: outputTok,
            ...(cacheReadTok !== undefined ? { cache_read_tokens: cacheReadTok } : {}),
            ...(cacheWriteTok !== undefined ? { cache_write_tokens: cacheWriteTok } : {}),
            ...(reasoningTok !== undefined ? { reasoning_tokens: reasoningTok } : {}),
          }
        : undefined,
  };
}

import type { PreparedPayload } from './payload.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import { normalizeUsage } from '@/services/usage/normalize.js';
void computeApprovalDiff;
