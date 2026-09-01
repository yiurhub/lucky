/** Provider failover chain (hermes `_fallback_chain` 1:1) — the turn loop
 *  tries the session/primary model first, then each entry of
 *  `defaults.model.fallback` in order, on classified auth / rate-limit /
 *  overflow / breaker-open failures. Runtimes are built lazily (only when a
 *  fallback is actually needed) so a healthy primary never pays for extra
 *  LLM clients. The circuit breaker is keyed per model (`ctx.llmStream.model`),
 *  so a fallback's failures never burn the primary's bucket. */
import { getTransportForModel } from '../transports/index.js';
import { createLLM } from '../factory/llm.js';
import type { LoopContext, TurnOptions } from '../query/types.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import { loadConfig } from '@/config/index.js';

const MAX_CHAIN = 3; // primary + 2 fallbacks

export interface ModelRuntime {
  modelId: string;
  ctx: LoopContext;
}

/** [primary, ...cfg.defaults.model.fallback], deduped, only ids that resolve
 *  to a real provider config, capped at MAX_CHAIN. The session-model override
 *  (`opts.modelId` — set by `engine.resolveLoopContext`) replaces the
 *  primary; the global fallback list stays. */
export function resolveFallbackChainIds(opts: TurnOptions): string[] {
  const cfg = loadConfig();
  const primary = opts.modelId || '';
  const chain: string[] = [];
  for (const id of [primary, ...(cfg.defaults?.model?.fallback ?? [])]) {
    if (!id || chain.includes(id)) continue;
    if (!getEffectiveModelConfig(id)) continue;
    chain.push(id);
    if (chain.length >= MAX_CHAIN) break;
  }
  return chain;
}

/** Build a full LoopContext for a model id — same construction as
 *  `factory/init.ts` doInit, per-model (transport + window + clients). */
export async function buildFallbackRuntime(modelId: string, opts: TurnOptions): Promise<ModelRuntime> {
  const modelCfg = getEffectiveModelConfig(modelId)?.model;
  return {
    modelId,
    ctx: {
      llmStream: await createLLM(true, opts.sessionId, opts.signal, modelId),
      llmNostream: await createLLM(false, opts.sessionId, opts.signal, modelId),
      transport: getTransportForModel(modelId),
      contextWindow: modelCfg?.contextWindow ?? 64000,
      maxTokens: modelCfg?.maxTokens ?? 0,
    },
  };
}
