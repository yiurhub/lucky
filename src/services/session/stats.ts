/** Aggregate stats for a session. Single place that reads the model cost table
 *  + walks messages to roll up tokens / cache / cost. Cached on .db + session.json
 *  mtime so repeated polls are free. */
import { join } from 'path';
import { cachedByMtimes } from '@/services/bootstrap/cache.js';
import { loadConfig } from '@/config/index.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import type { SessionStats } from './types.js';
import { configFile, sessionDir } from './config.js';
import { loadFullMessages } from './messages.js';
import { loadAllHistoricalMessages } from './messages.js';
import { aggregateUsage } from './normalize.js';
import { getSession } from './config.js';

export async function computeSessionStats(id: string, historical = true): Promise<SessionStats | null> {
  const session = await getSession(id);
  if (!session) return null;
  const dir = sessionDir(id);
  const files = [configFile(id), join(dir, 'checkpoints.db')];
  // dsh-owned transcripts advance the dsh log, not these files, so the log
  // position joins the cache key — without it the mtime cache never busts and
  // stats go stale.
  const { dshLogVersion } = await import('@/dsh/read.js');
  const version = await dshLogVersion(id).catch(() => null);
  const key = `stats:${id}:${historical ? 'h' : 'n'}${version != null ? `:dsh${version}` : ''}`;
  return cachedByMtimes(key, files, async () => {
    // Effective model: a session with an empty model follows the global
    // default, so resolve it the same way resolveModelId does for the LLM.
    const modelId = session.config.model || loadConfig().defaults?.model?.primary || '';
    const cfg = getEffectiveModelConfig(modelId);
    const contextWindow = cfg?.model.contextWindow ?? 0;
    const maxTokens = cfg?.model.maxTokens ?? 0;

    const currentMessages = await loadFullMessages(id);
    const byRole = { user: 0, assistant: 0, tool: 0, system: 0 };
    for (const m of currentMessages) {
      byRole[m.role] = (byRole[m.role] ?? 0) + 1;
    }
    // Skip mid-stream chunks (inputTokens undefined) and duplicate-zero
    // streaming chunks; the parent AIMessage carries the real number.
    let currentTokens = 0;
    for (let i = currentMessages.length - 1; i >= 0; i--) {
      const m = currentMessages[i];
      if (m.role === 'assistant' && typeof m.inputTokens === 'number' && m.inputTokens > 0) {
        currentTokens = m.inputTokens;
        break;
      }
    }
    if (currentTokens === 0) {
      for (const m of currentMessages) {
        if (typeof m.tokenCount === 'number') currentTokens += m.tokenCount;
      }
    }

    // `inputTokens` is the cumulative TOTAL (input+output) — kept this way so
    // the list ring matches /:id/history.totalTokens (ring invariant). Cost
    // must NOT use it: charging (input+output) at the input rate double-counts
    // every output token. `costInputTokens` is the true prompt input for costing.
    let inputTokens = 0;
    let costInputTokens = 0;
    let outputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let reasoningTokens = 0;
    if (historical) {
      const agg = aggregateUsage(await loadAllHistoricalMessages(id));
      if (agg) {
        inputTokens = agg.total;
        costInputTokens = agg.input > 0 ? agg.input : Math.max(0, agg.total - agg.output);
        outputTokens = agg.output;
        cacheRead = agg.cacheRead;
        cacheWrite = agg.cacheWrite;
        reasoningTokens = agg.reasoning;
      }
    }

    // Calculate cost using the model's cost table (historical only).
    // non-cached input = true input − cache_read (cache_read is a subset of
    // input on OpenAI-compatible providers). Mirrors usage.ts foldMessages.
    let cost: number | undefined = undefined;
    if (historical && costInputTokens > 0) {
      const modelCost = cfg?.model.cost;
      if (modelCost) {
        const nonCachedInput = Math.max(0, costInputTokens - cacheRead);
        cost =
          (nonCachedInput * modelCost.input +
            outputTokens * (modelCost.output ?? 0) +
            cacheRead * (modelCost.cacheRead ?? 0) +
            cacheWrite * (modelCost.cacheWrite ?? 0)) /
          1_000_000;
      }
    }

    return {
      id,
      modelId,
      effort: session.config.effort || 'max',
      contextWindow,
      maxTokens,
      currentTokens,
      usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
      byRole,
      tokensByRole: { input: inputTokens, output: outputTokens },
      cacheRead,
      cacheWrite,
      reasoningTokens,
      cost,
    };
  });
}
