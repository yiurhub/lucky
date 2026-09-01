/** The main loop: callModel → approveTool → tools → reviewOutput → compact
 *  → finalize. Pure orchestration; every helper lives in a sibling module. */
import crypto from 'crypto';
import type { BaseMessage } from '@langchain/core/messages';
import { estimateTokens, getMsgType } from '../graph/index.js';
import { persistCheckpoint } from '../checkpoint/index.js';
import * as registry from '../core/registry.js';
import { resolveFallbackChainIds, buildFallbackRuntime } from '../runtime/fallback.js';
import { shouldCompress } from '../core/compression-state.js';
import { getModeSnapshot } from '../core/mode-store.js';
import type { AgentStateType } from '../core/state.js';
import type { StreamChunk } from '../coordinator/types.js';
import type { IResponseMessage, FinishUsage, TipsData, ToolGroupItem, ToolGroupItemStatus } from '../wire.js';
import { callModelStream, callModelInvoke } from './call-model.js';
import { executeTools } from './execute.js';
import { runCompaction, compactionThresholdTokens, detectToolLoop, toolFingerprint } from './compact.js';
import { runPreflightCompress } from './preflight.js';
import { IterationBudget, PARENT_MAX_ITERATIONS } from './iteration-budget.js';
import type { CallModelResult } from './call-model.js';
import { partitionByMode, applyAcceptSession } from './approvals.js';
import { park } from './suspended.js';
import type { LoopContext, ParkSignal, TurnOptions } from './types.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import { markTurnInFlight, markTurnInterrupted, clearTurnMarkers } from '@/services/session/index.js';
import { getSessionPersona, loadConfig } from '@/config/index.js';
import { getCheckpointManager } from '@/services/checkpoints/checkpoint-manager.js';

/** Helper to build IResponseMessage frames. */
function buildFrame(type: string, data: unknown, msgId: string, conversationId: string): IResponseMessage {
  return { type, data, msg_id: msgId, conversation_id: conversationId };
}

/** Context size of a message list: the provider-reported `input_tokens` of
 *  the latest AI message when available (hermes post-response gate runs on
 *  real usage, not estimates), BPE fallback. cache_read + cache_creation are
 *  added in — canonical `promptTokens` per `normalizeUsage`. */
export function contextTokens(msgs: BaseMessage[]): number {
  const lastAi = [...msgs].reverse().find((m) => getMsgType(m) === 'ai');
  const um = (lastAi as any)?.usage_metadata;
  const real = um?.input_tokens;
  if (typeof real === 'number' && real > 0) {
    return real + (um?.input_token_details?.cache_read ?? 0) + (um?.input_token_details?.cache_creation ?? 0);
  }
  return estimateTokens(msgs);
}

/** reviewOutput's logic as a pure function: tool-loop detection + compaction
 *  threshold. Returns the state patch + whether compaction should run. */
export function reviewOutput(
  state: AgentStateType,
  ctx: LoopContext
): { state: Partial<AgentStateType>; needsCompaction: boolean } {
  const msgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
  const lastAi = [...msgs].reverse().find((m) => getMsgType(m) === 'ai');
  if (!lastAi) {
    return {
      state: {
        phase: 'done',
        errors: [...(state.errors ?? []), { node: 'reviewOutput', message: 'No AI response', timestamp: Date.now() }],
      },
      needsCompaction: false,
    };
  }
  if (detectToolLoop(msgs)) {
    return {
      state: {
        phase: 'done',
        errors: [
          ...(state.errors ?? []),
          {
            node: 'reviewOutput',
            message: `Tool loop detected (${toolFingerprint(lastAi)}); turn aborted`,
            timestamp: Date.now(),
          },
        ],
      },
      needsCompaction: false,
    };
  }
  const totalTokens = contextTokens(msgs);
  const cfg = loadConfig();
  const threshold = compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, cfg.compaction.threshold);
  const needsCompaction = !!(state.metadata as any)?.needsCompaction || totalTokens > threshold;
  return {
    state: {
      phase: needsCompaction ? 'compacting' : 'reviewing',
      metadata: { ...state.metadata, totalTokens, threshold, needsCompaction, reviewedAt: Date.now() },
    },
    needsCompaction,
  };
}

async function finalizeTurn(state: AgentStateType, opts: TurnOptions): Promise<void> {
  const msgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
  const last = msgs[msgs.length - 1] as any;
  if (last && getMsgType(last) === 'ai') {
    const text =
      typeof last.content === 'string'
        ? last.content
        : Array.isArray(last.content)
          ? last.content
              .filter((p: any) => p?.type === 'text')
              .map((p: any) => p.text)
              .join('')
          : '';
    if (text) {
      const registered = new Set(registry.listAgents().map((a) => a.name));
      if (registered.size > 0) {
        const seen = new Set<string>();
        for (const m of text.matchAll(/(?:^|\s)@([\w-]+)/g)) {
          const name = m[1];
          if (seen.has(name) || !registered.has(name)) continue;
          seen.add(name);
          registry.queueCommand(name, text);
        }
      }
    }
  }
}

/** Drive one full turn. Yields `StreamChunk` for the client (and `ParkSignal`
 *  internally — `pipeTurn` strips those). Returns the final state so the
 *  non-stream driver can extract the reply text. */
export async function* runTurn(
  ctx: LoopContext,
  state0: AgentStateType,
  opts: TurnOptions
): AsyncGenerator<StreamChunk | ParkSignal, AgentStateType> {
  const state: AgentStateType = {
    ...state0,
    messages: Array.isArray(state0.messages) ? [...state0.messages] : [],
    errors: [],
    metadata: { ...(state0.metadata as Record<string, unknown>) },
  };
  state.sessionId = opts.sessionId;
  state.personaId = getSessionPersona(opts.sessionId) || 'lucky';
  state.phase = 'executing';
  // Per-turn compaction attempt counter (real-time / between-calls path).
  // Reset every turn so a long multi-tool turn can use its full budget.
  state.metadata = { ...state.metadata, compressionAttempts: 0 };
  // Restart hot-recovery: mark this turn in-flight so a kill/crash leaves a
  // durable signal for the next hydrate. `interrupted` flips on an abort so the
  // finalize branch persists with source "interrupted" + a resume-pending note.
  let interrupted = false;
  void markTurnInFlight(opts.sessionId);

  // Per-turn tool state for tool_group snapshots.
  const toolState = new Map<string, ToolGroupItem>();
  const turnMsgId = crypto.randomUUID();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoning = 0;
  // Hermes turn_context preflight parity: compact an already-over-threshold
  // context before the first model call (replaces the old API-layer gateway
  // hygiene, which was one turn behind on the persisted checkpoint).
  yield* runPreflightCompress(state, ctx, opts);

  const budget = new IterationBudget(opts.maxIterations ?? PARENT_MAX_ITERATIONS);
  while (true) {
    // Hermes parity: each LLM iteration resets the per-turn checkpoint dedup.
    getCheckpointManager().newTurn();
    // Resolve the fallback chain + active model per-iteration so a config
    // hot-reload (CC per-iteration model resolution parity) picks up the new
    // model immediately. activeCtx/activeModel may be swapped by the refreshCtx
    // check below or by the error-driven fallback chain.
    const chainIds = resolveFallbackChainIds(opts);
    let activeCtx = ctx;
    let activeModel = chainIds[0] ?? opts.modelId ?? '';
    let activeSig = opts.modelSig ?? '';
    if (!budget.consume()) {
      // Cap reached. One grace iteration lets a boundary turn still reply
      // (budget_grace_call); a second attempt past the cap is the
      // budget_exhausted terminal reason (conversation_loop.py:1436-1442).
      if (budget.useGrace()) {
        // fall through — run one more iteration
      } else {
        const data: TipsData = {
          content: `Iteration budget exhausted (limit ${budget.limit}); stopping the turn.`,
          type: 'error',
        };
        yield buildFrame('error', data, turnMsgId, opts.sessionId) as StreamChunk;
        state.errors = [...(state.errors ?? []), { node: 'turn', message: 'budget_exhausted', timestamp: Date.now() }];
        state.metadata = {
          ...state.metadata,
          terminalReason: 'budget_exhausted',
          budgetUsed: budget.used,
          budgetLimit: budget.limit,
        };
        break;
      }
    }
    if (opts.signal?.aborted) {
      interrupted = true;
      break;
    }

    // CC per-iteration model/effort/provider resolution parity (claude.ts:1277
    // "mid-conversation model switching") + Hermes switch_model parity: if the
    // config changed the model/effort/provider mid-turn, rebuild the LLM clients
    // immediately so the next callModelStream uses the new settings — no need to
    // wait for the next turn.
    if (opts.refreshCtx) {
      const refreshed = await opts.refreshCtx(activeSig);
      if (refreshed) {
        // Announce a model swap; a pure effort/provider change (same modelId)
        // swaps the clients silently — no model changed to broadcast.
        if (refreshed.modelId !== activeModel) {
          const data: TipsData = {
            content: `Switched model from ${activeModel} to ${refreshed.modelId}`,
            type: 'info',
          };
          yield buildFrame('tips', data, turnMsgId, opts.sessionId) as StreamChunk;
        }
        activeCtx = refreshed.ctx;
        activeModel = refreshed.modelId;
        activeSig = refreshed.sig;
      }
    }

    // ── soft pressure gate (real-time compaction between API calls) ──
    // After the previous iteration appended tool results, check live token
    // pressure before the next model call. Bounded by MAX_COMPRESSION_ATTEMPTS
    // per turn + the anti-thrash gate (cooldown / blocked). Hermes `should_compress`.
    const threshold = compactionThresholdTokens(
      activeCtx.contextWindow,
      activeCtx.maxTokens,
      loadConfig().compaction.threshold
    );
    {
      const attempts = ((state.metadata as any)?.compressionAttempts ?? 0) as number;
      const totalTokens = estimateTokens(state.messages);
      if (shouldCompress(opts.sessionId, totalTokens, threshold, attempts)) {
        const data: TipsData = { content: 'Compacting context…', type: 'info' };
        yield { ...buildFrame('tips', data, turnMsgId, opts.sessionId), hidden: true } as StreamChunk;
        const c = yield* runCompaction(state, activeCtx, opts);
        const data2: TipsData = { content: 'Compaction complete', type: 'info' };
        yield buildFrame('tips', data2, turnMsgId, opts.sessionId) as StreamChunk; // CC compact_end: leave the compacting layout
        if (c.metadata) state.metadata = { ...state.metadata, ...c.metadata };
        if (c.messages) state.messages = c.messages;
        if (c.compacted) budget.refund(); // hermes: compress-continue doesn't consume an iteration
        state.metadata = { ...state.metadata, compressionAttempts: attempts + 1 };
      }
    }

    // ── callModel (hermes fallback-chain parity) ──
    // On a classified auth / rate-limit / overflow / breaker-open failure the
    // loop retries the NEXT model in `defaults.model.fallback` (lazily built
    // runtime). Only a chain-exhausted result is terminal — the error chunk
    // yields on that break, never on a non-terminal switch. The breaker is
    // per-model, so a fallback's failures stay on its own bucket.
    let cm: CallModelResult | undefined;
    for (let i = 0; ; i++) {
      try {
        // Sendbox phase hint (thought frame — the run phase drives the
        // ThoughtDisplay above the input; the frontend shows it as a tag
        // + elapsed while the model call runs).
        if (i === 0) {
          yield buildFrame(
            'thought',
            { subject: 'Thinking', description: '' },
            turnMsgId,
            opts.sessionId
          ) as StreamChunk;
        }
        cm = opts.streaming
          ? yield* callModelStream(state, activeCtx, { ...opts, toolState })
          : await callModelInvoke(state, activeCtx, opts);
      } catch (e: any) {
        // `breakerBeforeInvoke` throws outside callModel's try — an open
        // breaker on the current model is a failover trigger like any other.
        if (e?.name === 'CircuitBreakerOpen' && i < chainIds.length - 1) {
          const next = chainIds[i + 1]!;
          // CC query.ts:712-741 tombstone parity — the failed attempt already
          // streamed partial tokens to the client; emit a tombstone so the
          // renderer drops that ghost before the fallback's output begins.
          const data: TipsData = {
            content: `Switched from ${activeModel} to ${next}: ${String(e.message ?? '').slice(0, 160)}`,
            type: 'warning',
          };
          yield buildFrame('tips', data, turnMsgId, opts.sessionId) as StreamChunk;
          const rt = await buildFallbackRuntime(next, opts);
          activeCtx = rt.ctx;
          activeModel = rt.modelId;
          continue;
        }
        throw e;
      }
      if (!cm.fallback || i >= chainIds.length - 1) break;
      const next = chainIds[i + 1]!;
      if (cm.fallback === 'overflow') {
        // Only fail over when the next window actually fits the prompt —
        // otherwise keep needsCompaction so the loop compacts instead.
        const nextCfg = getEffectiveModelConfig(next)?.model;
        if (!nextCfg || (cm.inputTokens ?? 0) + (nextCfg.maxTokens ?? 0) > (nextCfg.contextWindow ?? 0)) break;
      }
      // CC query.ts:893-953 tombstone parity — drop the failed attempt's
      // partial streamed output before the fallback resumes.
      const data2: TipsData = {
        content: `Switched from ${activeModel} to ${next}: ${cm.errors?.[0]?.message ?? ''}`,
        type: 'warning',
      };
      yield buildFrame('tips', data2, turnMsgId, opts.sessionId) as StreamChunk;
      const rt = await buildFallbackRuntime(next, opts);
      activeCtx = rt.ctx;
      activeModel = rt.modelId;
    }

    if (cm!.orphanRemovals?.length)
      {state.messages = state.messages.filter((m) => !cm!.orphanRemovals!.some((r: any) => r.id && m.id === r.id));}
    if (cm!.errors?.length) {
      state.errors = [...(state.errors ?? []), ...cm!.errors];
      const data: TipsData = { content: cm!.errors[0]?.message ?? 'error', type: 'error' };
      yield buildFrame('error', data, turnMsgId, opts.sessionId) as StreamChunk;
    }
    const cmUsage = cm!.usage;
    if (cmUsage) {
      totalInputTokens += cmUsage.input_tokens ?? 0;
      totalOutputTokens += cmUsage.output_tokens ?? 0;
      totalCacheRead += cmUsage.cache_read_tokens ?? 0;
      totalCacheWrite += cmUsage.cache_write_tokens ?? 0;
      totalReasoning += cmUsage.reasoning_tokens ?? 0;
    }
    if (cm!.needsCompaction) {
      state.metadata = { ...state.metadata, needsCompaction: true };
    }
    if (cm!.done || !cm!.ok) {
      // moderation / breaker / abort / chain exhausted → finalize.
      break;
    }
    state.messages = [...state.messages, cm!.response!];
    // CC content_block_stop parity: persist the assistant message BEFORE
    // tools execute (and before the next iteration), so a crash mid-tool or
    // mid-loop no longer loses the completed response text. Awaited — the
    // durability guarantee is the point. The tools-end / finalize persists
    // below remain (they carry the tool results / final state).
    await persistCheckpoint(state.sessionId, state as unknown as Record<string, unknown>, { source: 'assistant' });
    state.pendingApprovals = cm.pendingApprovals ?? [];
    if (cm.acceptEdits !== undefined) state.metadata = { ...state.metadata, acceptEdits: cm.acceptEdits };

    const last = state.messages[state.messages.length - 1] as any;
    const hasToolCalls = !!last?.tool_calls?.length;

    // ── hard-overflow + tool calls: compact BEFORE executing the tools ──
    // call-model flagged the prompt as overflowing; instead of carrying that
    // overflowing prompt into the tool round-trip (and the next model call),
    // compact now. The tool calls live in the protected tail so they survive.
    if (hasToolCalls && (state.metadata as any)?.needsCompaction) {
      const attempts = ((state.metadata as any)?.compressionAttempts ?? 0) as number;
      if (shouldCompress(opts.sessionId, estimateTokens(state.messages), threshold, attempts)) {
        const data: TipsData = { content: 'Compacting…', type: 'info' };
        yield { ...buildFrame('tips', data, turnMsgId, opts.sessionId), hidden: true } as StreamChunk;
        const c = yield* runCompaction(state, activeCtx, opts);
        const data2: TipsData = { content: 'Compaction complete', type: 'info' };
        yield buildFrame('tips', data2, turnMsgId, opts.sessionId) as StreamChunk; // CC compact_end: leave the compacting layout
        if (c.metadata) state.metadata = { ...state.metadata, ...c.metadata };
        if (c.messages) state.messages = c.messages;
        if (c.compacted) budget.refund(); // hermes: compress-continue doesn't consume an iteration
        state.metadata = { ...state.metadata, compressionAttempts: attempts + 1, needsCompaction: false };
      }
    }

    if (!hasToolCalls) {
      const review = reviewOutput(state, activeCtx);
      Object.assign(state, review.state);
      const data: TipsData = { content: review.needsCompaction ? 'Compacting…' : 'Reviewing…', type: 'info' };
      yield { ...buildFrame('tips', data, turnMsgId, opts.sessionId), hidden: true } as StreamChunk;
      if (review.needsCompaction) {
        const c = yield* runCompaction(state, activeCtx, opts);
        const data2: TipsData = { content: 'Compaction complete', type: 'info' };
        yield buildFrame('tips', data2, turnMsgId, opts.sessionId) as StreamChunk; // CC compact_end: leave the compacting layout
        if (c.metadata) state.metadata = { ...state.metadata, ...c.metadata };
        if (c.messages) state.messages = c.messages;
        if (c.compacted) budget.refund(); // hermes: compress-continue doesn't consume an iteration
        continue;
      }
      break;
    }

    const hasAsk = last.tool_calls.some((tc: any) => tc.name === 'ask');

    if (!hasAsk && (state.pendingApprovals?.length ?? 0) > 0) {
      const mode = getModeSnapshot();
      const { toPrompt, autoApproved } = partitionByMode(state.pendingApprovals!, mode);
      // CC parity: a batch of tool calls needing approval is gated one at a
      // time, in order. Each parks a single approval, so the dialog renders
      // that tool alone and a decision binds only its toolCallId — the old
      // code parked the whole batch and one yes approved all of them. A denied
      // call is recorded for executeTools to emit `[Rejected]`; approved ones
      // ride in autoApproved so the tool runs without a second prompt.
      const rejected: Array<{ toolCallId: string; feedback?: string }> = [];
      let aborted = false;
      if (toPrompt.length > 0) {
        for (const a of toPrompt) {
          const { promise, signal } = park([
            {
              toolCallId: a.toolCallId,
              toolName: a.toolName,
              args: a.args,
              riskLevel: a.riskLevel,
              reason: a.reason,
              ...(a.diff ? { diff: a.diff } : {}),
              ...(a.canAlwaysAllow === false ? { canAlwaysAllow: false } : {}),
            },
          ]);
          yield signal;
          const resume = await promise;
          if (!resume) {
            aborted = true;
            state.errors = [
              ...(state.errors ?? []),
              { node: 'approveTool', message: 'aborted', timestamp: Date.now() },
            ];
            break;
          }
          if (resume.behavior === 'deny') {
            rejected.push({ toolCallId: a.toolCallId, feedback: resume.feedback });
            continue;
          }
          if (resume.option === 'accept-session') applyAcceptSession(a, resume.destination);
          autoApproved.push(a.toolCallId);
        }
      }
      state.pendingApprovals = [];
      state.metadata = {
        ...state.metadata,
        toolRejected: rejected.length > 0,
        autoApproved,
        ...(rejected.length ? { rejectedToolCalls: rejected } : {}),
      };
      if (aborted) break;
    }

    if (state.messages.some((m) => (m as any).tool_calls?.length)) {
      yield buildFrame('thought', { subject: 'Working', description: '' }, turnMsgId, opts.sessionId) as StreamChunk;
    }
    const toolMessages = yield* executeTools(state, opts);
    if (opts.signal?.aborted) {
      interrupted = true;
      break;
    }
    for (const tm of toolMessages) {
      const tcId = (tm as any).tool_call_id;
      const output = typeof (tm as any).content === 'string' ? (tm as any).content : String((tm as any).content ?? '');
      // Update toolState entry with result
      const existing = toolState.get(tcId);
      if (existing) {
        existing.status =
          output.startsWith('[Rejected]') || output.startsWith('[Error')
            ? ('Error' as ToolGroupItemStatus)
            : ('Success' as ToolGroupItemStatus);
        existing.result_display = output;
      }
    }
    // Emit per-tool completion frames — the frontend merge overlays
    // status/output onto the running frame, keeping its args/input, so
    // the summary card ends with the final state.
    for (const [tcId, item] of toolState) {
      const failed = item.status === 'Error';
      yield buildFrame(
        'tool_call',
        {
          call_id: tcId,
          name: item.name,
          status: failed ? 'error' : 'completed',
          ...(failed
            ? { error: typeof item.result_display === 'string' ? item.result_display : 'tool failed' }
            : { output: typeof item.result_display === 'string' ? item.result_display : '' }),
        },
        turnMsgId,
        opts.sessionId
      ) as StreamChunk;
    }
    state.messages = [...state.messages, ...toolMessages];
    void persistCheckpoint(state.sessionId, state as unknown as Record<string, unknown>, { source: 'tools' });
  }

  await finalizeTurn(state, opts);
  state.phase = 'done';
  // Clear the sendbox phase hint (empty thought frame ends the tag display).
  yield buildFrame('thought', { subject: '', description: '' }, turnMsgId, opts.sessionId) as StreamChunk;
  // Emit finish frame with usage totals (cache/reasoning ride along when any
  // call in the turn reported them — the dsh projection folds the split into
  // a disjoint TokenUsage).
  const finishData: FinishUsage = {
    input_tokens: totalInputTokens,
    output_tokens: totalOutputTokens,
    ...(totalCacheRead > 0 ? { cache_read_tokens: totalCacheRead } : {}),
    ...(totalCacheWrite > 0 ? { cache_write_tokens: totalCacheWrite } : {}),
    ...(totalReasoning > 0 ? { reasoning_tokens: totalReasoning } : {}),
  };
  yield buildFrame('finish', finishData, turnMsgId, opts.sessionId) as StreamChunk;
  if (interrupted) {
    // CC query.ts:1015-1052 parity: an aborted turn's terminal reason is
    // `aborted_streaming`, and the dangling tool tail (an assistant that
    // emitted tool_calls the abort cut off before executeTools ran) is
    // sanitized so the persisted state is immediately valid — the next
    // hydrate's transcript-tail inference also recovers it, but cleaning
    // here avoids a transient invalid state and the UNKNOWN tool_results
    // signal "inspect state before retrying".
    try {
      const { stripDanglingToolCallTail } = await import('../core/message-filter.js');
      state.messages = stripDanglingToolCallTail(state.messages);
    } catch {
      /* best-effort — hydrate recovery is the backstop */
    }
    state.metadata = { ...state.metadata, terminalReason: 'aborted_streaming' };
    void markTurnInterrupted(state.sessionId, 'aborted');
    await persistCheckpoint(state.sessionId, state as unknown as Record<string, unknown>, { source: 'interrupted' });
  } else {
    void clearTurnMarkers(state.sessionId);
    state.metadata = {
      ...state.metadata,
      needsCompaction: false,
      finalizedAt: Date.now(),
      terminalReason: 'completed',
    };
    await persistCheckpoint(state.sessionId, state as unknown as Record<string, unknown>, { source: 'finalize' });
  }
  return state;
}

/** Non-streaming turn: drain the loop to completion (or the first park, which
 *  non-stream can't satisfy — surfaces as an "[Interrupted]" string, matching
 *  the graph path's `isInterrupted` handling). Returns the reply text. */
export async function runTurnSync(ctx: LoopContext, state: AgentStateType, opts: TurnOptions): Promise<string> {
  const gen = runTurn(ctx, state, { ...opts, streaming: false });
  let finalState: AgentStateType | undefined;
  while (true) {
    const { value, done } = await gen.next();
    if (done) {
      finalState = value;
      break;
    }
    if (value && (value as ParkSignal).__park) {
      (value as ParkSignal).resolve(undefined);
      return '[Interrupted: approval required — use streaming mode]';
    }
  }
  const msgs: BaseMessage[] = Array.isArray(finalState?.messages) ? finalState!.messages : [];
  const lastAi = [...msgs].reverse().find((m) => getMsgType(m) === 'ai');
  const text = lastAi
    ? typeof lastAi.content === 'string'
      ? lastAi.content
      : Array.isArray(lastAi.content)
        ? lastAi.content
            .filter((p: any) => p?.type === 'text')
            .map((p: any) => p.text)
            .join('')
        : ''
    : '';
  const errors = finalState?.errors?.length
    ? `\n[Errors: ${finalState.errors.map((e) => `${e.node}: ${e.message}`).join('; ')}]`
    : '';
  return (text || 'No response') + errors;
}
