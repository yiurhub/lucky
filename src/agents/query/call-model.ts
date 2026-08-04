/** callModel: streaming + non-streaming variants + post-response finalize. */
import { AIMessage, AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import { recordPromptTokens } from "../core/compression-state.js";
import { writeUsageRow } from "../checkpoint/index.js";
import { computeCallCost } from "@/services/usage/cost.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { computeApprovalDiff } from "../graph/approval.js";
import { buildPendingApprovals } from "./approvals.js";
import { buildToolSet } from "./tools.js";
import { preparePayload } from "./payload.js";
import { breakerBeforeInvoke, breakerSuccess, breakerRateLimit, breakerExhausted, CircuitBreakerOpen, isContextOverflow, isInsufficientBalance, isModeration, isRateLimit, isRetryable, isAuthError, retryDelay, MAX_RETRIES, LLM_TIMEOUT_MS, sleep } from "./breaker.js";
import { repairMessageSequence } from "../core/message-filter.js";
import type { LoopContext, TurnOptions } from "./types.js";
import type { AgentStateType, GraphError, ToolApproval } from "../core/state.js";
import type { StreamChunk } from "../coordinator/types.js";
import logger from "@/utils/logger.js";

const log = logger("loop");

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
  fallback?: "auth" | "ratelimit" | "overflow" | "breaker";
  /** Provider-reported input tokens of the failing attempt (overflow path). */
  inputTokens?: number;
}

export function callModelError(e: any, sessionId?: string): CallModelResult {
  if (isContextOverflow(e)) {
    log.warn({ sessionId, err: e.message }, "context overflow — routing to compact");
    return { ok: false, needsCompaction: true, fallback: "overflow", errors: [{ node: "callModel", message: "context overflow — compacting", timestamp: Date.now() }] };
  }
  if (isModeration(e)) {
    return { ok: false, done: true, errors: [{ node: "callModel", message: "Content moderation rejected the request. Try without images or switch providers.", timestamp: Date.now(), code: "moderation" }] };
  }
  if (isInsufficientBalance(e)) {
    // Permanent account state — no retry, no circuit-breaker trip (the
    // breaker is global; one drained account must not starve other providers).
    return { ok: false, done: true, errors: [{ node: "callModel", message: "LLM failed: 账户余额不足，请前往模型服务商充值后重试", timestamp: Date.now(), code: "insufficient_balance" }] };
  }
  const isBreaker = e.name === "CircuitBreakerOpen";
  if (isBreaker) {
    return { ok: false, done: true, fallback: "breaker", errors: [{ node: "callModel", message: "LLM temporarily unavailable (circuit breaker open)", timestamp: Date.now() }] };
  }
  if (isAuthError(e)) {
    // Broken credential/endpoint — non-retryable here, but fail over to the
    // next provider instead of ending the turn (hermes auth_failover).
    return { ok: false, done: true, fallback: "auth", errors: [{ node: "callModel", message: `LLM failed: ${e.message}`, timestamp: Date.now() }] };
  }
  return { ok: false, done: true, errors: [{ node: "callModel", message: `LLM failed: ${e.message}`, timestamp: Date.now() }] };
}

/** Streaming callModel: drives `llm.stream()` directly and emits the same
 *  `StreamChunk` variants the graph's streamMode used to derive. Retry /
 *  timeout / circuit-breaker wrap the stream creation; `retry` chunks ride
 *  the `onChunk` side-channel. */
export async function* callModelStream(state: AgentStateType, ctx: LoopContext, opts: TurnOptions): AsyncGenerator<StreamChunk, CallModelResult> {
  // Per-model breaker bucket — one provider's 429s must not short-circuit
  // turns on other models (zhipu down ≠ ollama down).
  const breakerKey = String(ctx.llmStream?.model ?? ctx.llmNostream?.model ?? state.sessionId ?? "default");
  const prepared = await preparePayload(state, ctx);
  if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) {
    log.info({ sessionId: state.sessionId, inputTokens: prepared.inputTokens }, "proactive compaction: next call would overflow");
    return { ok: false, needsCompaction: true, fallback: "overflow", inputTokens: prepared.inputTokens, orphanRemovals: prepared.orphanRemovals };
  }
  const llmWithTools = ctx.llmStream.bindTools(buildToolSet(opts));
  const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));

  const toolAcc = new Map<number, { id?: string; name?: string; argsStr?: string }>();
  const emittedToolIds = new Set<string>();
  let lastAiId: string | null = null;
  let thinkingFor: string | null = null;
  let acc: AIMessageChunk | undefined;
  let lastErr: Error | null = null;

  breakerBeforeInvoke(breakerKey);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const stream = await llmWithTools.stream(payload, { timeout: LLM_TIMEOUT_MS, signal: opts.signal });
      for await (const chunk of stream) {
        if (opts.signal?.aborted) return { ok: false, done: true };
        acc = acc ? acc.concat(chunk as AIMessageChunk) : (chunk as AIMessageChunk);
        const msg = chunk as any;
        if (msg.id && msg.id !== lastAiId) { lastAiId = msg.id; yield { type: "message_start", agent: opts.agentName, id: msg.id }; }
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        if (typeof msg.content === "string" && msg.content.length > 0) yield { type: "token", content: msg.content, agent: opts.agentName };
        for (const b of blocks) {
          if (b.thinking) {
            if (thinkingFor !== msg.id) { thinkingFor = msg.id; yield { type: "thinking_start", agent: opts.agentName }; }
            yield { type: "thinking", content: b.thinking, agent: opts.agentName };
          }
          if (b.text) yield { type: "token", content: b.text, agent: opts.agentName };
        }
        const ak = msg.additional_kwargs ?? {};
        const rk = typeof ak.reasoning_content === "string" ? ak.reasoning_content : typeof ak.reasoning === "string" ? ak.reasoning : "";
        if (rk) {
          if (thinkingFor !== msg.id) { thinkingFor = msg.id; yield { type: "thinking_start", agent: opts.agentName }; }
          yield { type: "thinking", content: rk, agent: opts.agentName };
        }
        const tcc = msg.tool_call_chunks;
        if (Array.isArray(tcc)) {
          for (const tc of tcc) {
            const idx = tc.index ?? 0;
            const a = toolAcc.get(idx) || {};
            if (tc.id) a.id = tc.id;
            if (tc.name) a.name = tc.name;
            if (tc.args) a.argsStr = (a.argsStr ?? "") + String(tc.args ?? "");
            toolAcc.set(idx, a);
          }
          for (const [_idx, a] of toolAcc) {
            if (!a.name || !a.argsStr) continue;
            const tcId = a.id || `tool_${_idx}`;
            if (emittedToolIds.has(tcId)) continue;
            try {
              const input = JSON.parse(a.argsStr);
              if (typeof input !== "object" || !input || Object.keys(input).length === 0) continue;
              emittedToolIds.add(tcId);
              yield { type: "tool_start", name: a.name, toolCallId: tcId, input, argsText: a.argsStr, agent: opts.agentName };
            } catch { /* args fragment incomplete */ }
          }
        }
      }
      breakerSuccess(breakerKey);
      const response = finalizeResponse(acc);
      return await finalizeCallModel(state, ctx, response, prepared, opts);
    } catch (e: any) {
      lastErr = e;
      // User-initiated abort (client disconnect / new message supersedes the
      // turn) is not an error — surface it as a clean done so the transcript
      // doesn't accumulate a bogus "LLM failed: aborted" entry.
      if (opts.signal?.aborted || e.name === "AbortError") return { ok: false, done: true };
      if (!isRetryable(e)) return callModelError(e, state.sessionId);
      const delay = retryDelay(e, attempt);
      if (isRateLimit(e)) {
        if (breakerRateLimit(breakerKey, e)) return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);
      }
      if (attempt < MAX_RETRIES - 1) {
        opts.onChunk?.({ type: "retry", attempt: attempt + 1, max: MAX_RETRIES, delayMs: Math.round(delay), error: e.message.slice(0, 160) });
        await sleep(delay);
      }
    }
  }
  breakerExhausted(breakerKey, lastErr);
  return classifyRetryExhausted(lastErr, state.sessionId, "LLM stream failed");
}

/** Retry-exhausted terminal: a rate-limit storm becomes a failover trigger
 *  (hermes: rate-limited → `_try_activate_fallback`). Auth failures reach
 *  `callModelError`'s auth branch the same way — also a failover trigger. */
function classifyRetryExhausted(lastErr: Error | null, sessionId: string | undefined, fallbackText: string): CallModelResult {
  if (lastErr && isRateLimit(lastErr)) {
    return { ok: false, done: true, fallback: "ratelimit", errors: [{ node: "callModel", message: `LLM failed: ${lastErr.message}`, timestamp: Date.now() }] };
  }
  return callModelError(lastErr ?? new Error(fallbackText), sessionId);
}

/** Non-streaming callModel: same payload + retry, single `invoke`. Used by
 *  the non-stream turn driver. */
export async function callModelInvoke(state: AgentStateType, ctx: LoopContext, opts: TurnOptions): Promise<CallModelResult> {
  const prepared = await preparePayload(state, ctx);
  if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) {
    return { ok: false, needsCompaction: true, fallback: "overflow", inputTokens: prepared.inputTokens, orphanRemovals: prepared.orphanRemovals };
  }
  const llmWithTools = ctx.llmNostream.bindTools(buildToolSet(opts));
  const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));
  let lastErr: Error | null = null;
  const breakerKey = String(ctx.llmNostream?.model ?? ctx.llmStream?.model ?? state.sessionId ?? "default");
  breakerBeforeInvoke(breakerKey);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const p = llmWithTools.invoke(payload, { timeout: LLM_TIMEOUT_MS, signal: opts.signal });
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1000}s`)), LLM_TIMEOUT_MS + 5000));
      const response = await Promise.race([p, timeout]);
      breakerSuccess(breakerKey);
      return await finalizeCallModel(state, ctx, response, prepared, opts);
    } catch (e: any) {
      lastErr = e;
      // User-initiated abort (client disconnect / new message supersedes the
      // turn) is not an error — surface it as a clean done so the transcript
      // doesn't accumulate a bogus "LLM failed: aborted" entry.
      if (opts.signal?.aborted || e.name === "AbortError") return { ok: false, done: true };
      if (!isRetryable(e)) return callModelError(e, state.sessionId);
      const delay = retryDelay(e, attempt);
      if (isRateLimit(e)) {
        if (breakerRateLimit(breakerKey, e)) return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);
      }
      if (attempt < MAX_RETRIES - 1) {
        opts.onChunk?.({ type: "retry", attempt: attempt + 1, max: MAX_RETRIES, delayMs: Math.round(delay), error: e.message.slice(0, 160) });
        await sleep(delay);
      }
    }
  }
  breakerExhausted(breakerKey, lastErr);
  return classifyRetryExhausted(lastErr, state.sessionId, "LLM invoke failed");
}

/** Merge a streamed chunk chain into a concrete AIMessage with parsed
 *  tool_calls. Always rebuilt from `tool_call_chunks` (the raw streamed
 *  source) — NOT from langchain's aggregated `a.tool_calls`, which mints
 *  fresh uuids for ids the provider omitted. */
export function finalizeResponse(acc: AIMessageChunk | undefined): BaseMessage {
  if (!acc) return new AIMessage({ content: "" });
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
      if (tc.args) e.argsStr = (e.argsStr ?? "") + String(tc.args ?? "");
      byIdx.set(idx, e);
    }
    toolCalls = [];
    for (const [idx, e] of byIdx) {
      let args: any = {};
      try { args = JSON.parse(e.argsStr ?? "{}"); } catch {}
      toolCalls.push({ id: e.id ?? `tool_${idx}`, name: e.name ?? "tool", args });
    }
  } else if (Array.isArray(a.tool_calls) && a.tool_calls.length) {
    toolCalls = a.tool_calls;
  }
  return new AIMessage({
    content: a.content, additional_kwargs: a.additional_kwargs,
    usage_metadata: a.usage_metadata, id: a.id, tool_calls: toolCalls,
  } as any);
}

/** Shared post-response work: stamp the wall-clock `createdAt`, record prompt
 *  tokens for compaction effectiveness tracking, write a per-call row to the
 *  global usage store (C2), build the approval gate. */
export async function finalizeCallModel(state: AgentStateType, _ctx: LoopContext, response: BaseMessage, prepared: PreparedPayload, opts: TurnOptions): Promise<CallModelResult> {
  const raw = response as any;
  if (raw && typeof raw === "object") {
    if (!raw.additional_kwargs || typeof raw.additional_kwargs !== "object") raw.additional_kwargs = {};
    if (typeof raw.additional_kwargs.createdAt !== "number") raw.additional_kwargs.createdAt = Date.now();
  }
  try {
    const usage = raw?.usage_metadata ?? {};
    const promptTokens =
      typeof usage.input_tokens === "number" && usage.input_tokens > 0 ? usage.input_tokens
        : typeof usage.total_tokens === "number" ? Math.max(0, usage.total_tokens - (usage.output_tokens ?? 0)) : 0;
    if (promptTokens > 0 && state.sessionId) {
      recordPromptTokens(state.sessionId, promptTokens, Math.floor(_ctx.contextWindow * 0.92), promptTokens);
    }
    // Per-call usage log — written now so cumulative usage is current before a
    // checkpoint prune (C2). message_id dedups via INSERT OR IGNORE; the
    // prune-time INSERT stays as backfill for legacy rows.
    const msgId = (response as any).id;
    if (state.sessionId && typeof msgId === "string" && msgId) {
      const details = usage.output_token_details ?? {};
      const reasoningTokens = typeof details.reasoning_tokens === "number" ? details.reasoning_tokens
        : typeof details.reasoning === "number" ? details.reasoning : null;
      const modelName = raw?.response_metadata?.model_name ?? null;
      const inputTok = typeof usage.input_tokens === "number" ? usage.input_tokens : null;
      const outputTok = typeof usage.output_tokens === "number" ? usage.output_tokens : null;
      const cacheRead = typeof usage.input_token_details?.cache_read === "number" ? usage.input_token_details.cache_read : null;
      const cacheWrite = typeof usage.input_token_details?.cache_creation === "number" ? usage.input_token_details.cache_creation : null;
      const totalTok = typeof usage.total_tokens === "number" ? usage.total_tokens : (inputTok ?? 0) + (outputTok ?? 0);
      // LangChain 的 input_tokens 是 TOTAL（input + cache_read + cache_write），
      // 所以 输入·未命中(fresh) = input − cacheRead − cacheWrite。
      const fresh = inputTok != null ? Math.max(0, inputTok - (cacheRead ?? 0) - (cacheWrite ?? 0)) : Math.max(0, totalTok - (outputTok ?? 0));
      const provider = modelName ? getEffectiveModelConfig(modelName)?.provider ?? null : null;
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
        model: typeof modelName === "string" && modelName ? modelName : null,
        provider,
        latencyMs: null,
        statusCode: 200,
        inputTokenSemantics: inputTok != null ? 1 : null,
        inputCostUsd: costs.inputCostUsd,
        outputCostUsd: costs.outputCostUsd,
        cacheReadCostUsd: costs.cacheReadCostUsd,
        cacheWriteCostUsd: costs.cacheWriteCostUsd,
        totalCostUsd: costs.totalCostUsd,
      });
    }
  } catch {}
  const pending = await buildPendingApprovals(response, !!opts.unattended);
  return { ok: true, response, pendingApprovals: pending, acceptEdits: opts.mode === "accept-edits", orphanRemovals: prepared.orphanRemovals };
}

import type { PreparedPayload } from "./payload.js";
void computeApprovalDiff;