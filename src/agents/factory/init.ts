/** Lazy single-flight agent init + readiness gate.
 *
 *  initAgent used to run inline at startup and block bind via whenIdle.
 *  Now it kicks off on first `agentReady()` call (single-flight — concurrent
 *  callers share the same Promise) so the graph compile happens lazily and
 *  the server can bind before graph is ready. First chat pays a one-shot
 *  compile cost; subsequent chats hit the cached `compiled` immediately. */
import { getTransportForModel } from '../transports/index.js';
import type { LoopContext } from '../query/index.js';
import { initBuiltinTools } from '../core/tool-registry.js';
import { createLLM } from './llm.js';
import logger from '@/utils/logger.js';
import { loadConfig } from '@/config/index.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';

const log = logger('agent');

let loopCtx: LoopContext | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;

export async function initAgent(): Promise<void> {
  return (initPromise ??= doInit());
}

async function doInit(): Promise<void> {
  if (initialized) return;
  try {
    await initBuiltinTools();
    const config = loadConfig();
    if (!getEffectiveModelConfig(config.defaults?.model?.primary || '')) {
      log.warn('No model config — agent not initialized');
      return;
    }

    const modelId = config.defaults?.model?.primary || '';
    const modelCfg = getEffectiveModelConfig(modelId)?.model;
    const ctxWindow = modelCfg?.contextWindow ?? 64000;
    const maxOut = modelCfg?.maxTokens ?? 0;
    const transport = getTransportForModel(modelId);

    loopCtx = {
      llmStream: await createLLM(true),
      llmNostream: await createLLM(false),
      transport,
      contextWindow: ctxWindow,
      maxTokens: maxOut,
    };
    initialized = true;
  } finally {
    // A failed attempt must not poison the gate: clear the memo so the next
    // agentReady() re-runs doInit against the (possibly hot-reloaded) config.
    if (!initialized) initPromise = null;
  }
}

/** Awaitable gate: returns the init Promise (already in-flight or done).
 *  Every entry point that needs `loopCtx` ready must `await agentReady()`
 *  first. */
export function agentReady(): Promise<void> {
  return (initPromise ??= doInit());
}

export function isAgentInitialized(): boolean {
  return initialized;
}
/** Live loop context (LLM clients + budget). Truthy once `doInit` succeeds —
 *  used by the health route as an "agent reachable" signal without spinning
 *  up a full turn. */
export function getChatAgent(): LoopContext | null {
  return loopCtx;
}
