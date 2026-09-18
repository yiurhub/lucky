/** Compatibility surface. The QueryEngine loop is gone — turns run natively
 *  through the dsh agent driver (`src/dsh/loop.ts`); everything here either
 *  re-exports that driver or the loop-free core (tools, registry, mode). */
export { invoke, ensureDshAgent, resolvePark, isChatDrivenSession, type InvokeOptions } from '@lucky/dsh-core/loop.js';
import { isDshHostReady, startDshHost } from '@lucky/dsh-core/host.js';
export { isDshHostReady as isAgentInitialized, startDshHost };

/** Kept as an awaitable no-op: callers init the agent before first turn and
 *  the native driver only needs the dsh host, which boots in the `dsh` phase. */
export async function initAgent(): Promise<void> {}

export function agentReady(): boolean {
  return isDshHostReady();
}

// Core surface — state, registry, mode.
export { DEFAULT_SESSION, type AgentMode } from './core/state.js';
export { setMode, getModeSnapshot, hydrateMode } from './core/mode-store.js';
export {
  listAgents,
  getAgent,
  registerAgent,
  unregisterAgent,
  queueCommand,
  consumeCommand,
  type AgentRecord,
} from './core/registry.js';
export { evaluateToolApproval } from '@lucky/permissions-core';

export * from './registry.js';
export * from './state.js';
export * from './mode-store.js';
export * from './wire.js';
export * from './query/types.js';
