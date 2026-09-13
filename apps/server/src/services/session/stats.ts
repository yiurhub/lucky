/** Aggregate stats for a session. Single place that reads the model cost table
 *  + walks messages to roll up tokens / cache / cost. Cached on the dsh log
 *  version so repeated polls are free. */
import type { LlmModelReasoningInfo } from '@deepseek-ai/dsh-llm';
import type { SessionMessage, SessionStats } from './types.js';
import { getSession } from './config.js';
import { loadFullMessages, loadAllHistoricalMessages } from './messages.js';
import { dshTrajectoryKinds } from '@/dsh/read.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import { loadConfig } from '@/config/index.js';
import { cachedByMtimes } from '@/services/bootstrap/cache.js';

/** Structural face of the host's llm facility (dsh types it generically). */
interface LlmFace {
  resolveModelInfo(p: string, m: string): Promise<{ reasoning?: LlmModelReasoningInfo }>;
  resolveCallConfig(c: { provider: string; model: string; reasoningEffort?: unknown }): Promise<{
    reasoningEffort?: string;
  }>;
}

/** The bound model's dsh-native effort vocabulary (`ctx.llm.resolveModelInfo`
 *  reasoning block) — the levels the console effort slider offers. An absent
 *  `defaultEffort` is materialized through the same call-config resolution the
 *  request path uses, so the UI can show the model-default node's dsh name.
 *  An empty modelId follows the global default. Null when the host is down,
 *  the route doesn't resolve, or the model exposes no reasoning metadata. */
export async function sessionReasoning(modelId?: string): Promise<LlmModelReasoningInfo | null> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return null;
    const { splitModelId } = await import('./config.js');
    const route = await splitModelId(modelId || loadConfig().defaults?.model?.primary || '');
    if (!route.model) return null;
    const ctx = await getDshContext();
    const llm = (ctx as unknown as { llm?: LlmFace }).llm;
    if (!llm) return null;
    const info = await llm.resolveModelInfo(route.provider, route.model);
    if (!info?.reasoning?.efforts.length) return null;
    const reasoning = { ...info.reasoning };
    if (!reasoning.defaultEffort) {
      const { ReasoningEffortId } = await import('@deepseek-ai/dsh-llm');
      const resolved = await llm.resolveCallConfig(route);
      if (resolved.reasoningEffort && reasoning.efforts.some((e) => e.id === resolved.reasoningEffort)) {
        reasoning.defaultEffort = ReasoningEffortId(resolved.reasoningEffort);
      }
    }
    return reasoning;
  } catch {
    return null;
  }
}

export async function computeSessionStats(id: string, historical = true): Promise<SessionStats | null> {
  const session = await getSession(id);
  if (!session) return null;
  // The transcript advances with the dsh log — its version is the cache key,
  // along with the effective model: a default-model switch (providers page)
  // must re-resolve reasoning metadata even when the log version stands still.
  const { dshLogVersion } = await import('@/dsh/read.js');
  const version = await dshLogVersion(id).catch(() => null);
  const modelId = session.config.model || loadConfig().defaults?.model?.primary || '';
  const key = `stats:${id}:${historical ? 'h' : 'n'}${version != null ? `:dsh${version}` : ''}:${modelId}`;
  return cachedByMtimes(key, [], async () => {
    // Effective model: a session with an empty model follows the global
    // default, so resolve it the same way resolveModelId does for the LLM.
    const cfg = getEffectiveModelConfig(modelId);
    const contextWindow = cfg?.model.contextWindow ?? 0;
    const maxTokens = cfg?.model.maxTokens ?? 0;

    const currentMessages = await loadFullMessages(id);
    const byRole = { user: 0, assistant: 0, tool: 0, system: 0 };
    for (const m of currentMessages) {
      byRole[m.role] = (byRole[m.role] ?? 0) + 1;
    }
    // The distribution the session card charts — dsh's own trajectory kinds
    // over this session's durable records (dsh/read.ts owns the rules).
    const byKind = (await dshTrajectoryKinds(id)) ?? {
      system: 0,
      user: 0,
      context: 0,
      compacted: 0,
      message: 0,
      tool: 0,
      subtool: 0,
    };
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
      effort: session.config.effort || 'auto',
      contextWindow,
      maxTokens,
      currentTokens,
      usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
      byRole,
      byKind,
      tokensByRole: { input: inputTokens, output: outputTokens },
      cacheRead,
      cacheWrite,
      reasoningTokens,
      cost,
    };
  });
}

/** Sum every assistant message's usage fields. `total` = sum of
 *  `usageTokens` (= provider total_tokens per turn); used by both
 *  stats aggregation and the propagated message written back to the
 *  user session after a delegated run. Returns undefined when no
 *  assistant reported any usage. */
export function aggregateUsage(msgs: SessionMessage[]):
  | {
      input: number;
      output: number;
      total: number;
      cacheRead: number;
      cacheWrite: number;
      reasoning: number;
    }
  | undefined {
  let input = 0,
    output = 0,
    total = 0,
    cacheRead = 0,
    cacheWrite = 0,
    reasoning = 0;
  let seen = false;
  for (const m of msgs) {
    if (m.role !== 'assistant') continue;
    if (typeof m.usageTokens === 'number') {
      total += m.usageTokens;
      seen = true;
    }
    if (typeof m.inputTokens === 'number') {
      input += m.inputTokens;
      seen = true;
    }
    if (typeof m.outputTokens === 'number') {
      output += m.outputTokens;
      seen = true;
    }
    if (typeof m.cacheRead === 'number') {
      cacheRead += m.cacheRead;
      seen = true;
    }
    if (typeof m.cacheWrite === 'number') {
      cacheWrite += m.cacheWrite;
      seen = true;
    }
    if (typeof m.reasoningTokens === 'number') {
      reasoning += m.reasoningTokens;
      seen = true;
    }
  }
  return seen ? { input, output, total, cacheRead, cacheWrite, reasoning } : undefined;
}
