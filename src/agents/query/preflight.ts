/** Hermes `turn_context.py` preflight compression 1:1 — before the first
 *  model call of a turn, compact an already-over-threshold context, up to 3
 *  passes, stopping when a pass makes no progress (token/row count unchanged)
 *  or drops below the threshold. Shares the per-turn `compressionAttempts`
 *  budget with the in-loop soft gate so the two together never exceed
 *  MAX_COMPRESSION_ATTEMPTS. Replaces the old API-layer `maybeGatewayCompress`
 *  (fixed 85% gate over the PERSISTED checkpoint — one turn behind the
 *  in-memory state this runs on). */
import { loadConfig } from '@/config/index.js';
import { shouldCompress } from '../core/compression-state.js';
import { compactionThresholdTokens } from '../core/compression-constants.js';
import { runCompaction } from './compact.js';
import { contextTokens } from './turn.js';
import type { AgentStateType } from '../core/state.js';
import type { LoopContext, TurnOptions } from './types.js';
import type { StreamChunk } from '../coordinator/types.js';
import type { IResponseMessage, TipsData } from '../wire.js';

const MAX_PREFLIGHT_PASSES = 3;

export async function* runPreflightCompress(
  state: AgentStateType,
  ctx: LoopContext,
  opts: TurnOptions
): AsyncGenerator<StreamChunk, void> {
  const sid = state.sessionId;
  const threshold = compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, loadConfig().compaction.threshold);
  const attempts = ((state.metadata as any)?.compressionAttempts ?? 0) as number;
  if (opts.signal?.aborted || !shouldCompress(sid, contextTokens(state.messages), threshold, attempts)) return;

  for (let pass = 0; pass < MAX_PREFLIGHT_PASSES; pass++) {
    if (opts.signal?.aborted) return;
    const before = { count: state.messages.length, tokens: contextTokens(state.messages) };
    const data: TipsData = { content: 'Compacting…', type: 'info' };
    yield { type: 'tips', data, msg_id: '', conversation_id: sid } as StreamChunk;
    const c = yield* runCompaction(state, ctx, opts);
    const data2: TipsData = { content: 'Compaction complete', type: 'info' };
    yield { type: 'tips', data: data2, msg_id: '', conversation_id: sid } as StreamChunk;
    if (c.metadata) state.metadata = { ...state.metadata, ...c.metadata };
    if (c.messages) state.messages = c.messages;
    if (!c.compacted) return; // blocked / failed — stop for this turn
    state.metadata = { ...state.metadata, compressionAttempts: attempts + pass + 1 };
    const after = { count: state.messages.length, tokens: contextTokens(state.messages) };
    if (after.tokens >= before.tokens && after.count >= before.count) return; // no progress — stop
    if (after.tokens <= threshold) return; // below threshold — done
  }
}
