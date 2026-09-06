/** Compatibility surface. The QueryEngine loop is gone — turns run natively
 *  through the dsh agent driver (`src/dsh/loop.ts`); everything here either
 *  re-exports that driver or the loop-free core (tools, registry, mode). */
export { invoke, ensureDshAgent, resolvePark, isChatDrivenSession, type InvokeOptions } from '@/dsh/loop.js';
import { isDshHostReady, startDshHost } from '@/dsh/host.js';
export { isDshHostReady as isAgentInitialized, startDshHost };

/** Kept as an awaitable no-op: callers init the agent before first turn and
 *  the native driver only needs the dsh host, which boots in the `dsh` phase. */
export async function initAgent(): Promise<void> {}

export function agentReady(): boolean {
  return isDshHostReady();
}

// Core surface — tools, registry, mode.
export { DEFAULT_SESSION, type AgentMode } from './core/state.js';
export {
  InteractiveType,
  ToolMeta,
  toolMeta,
  toolDisplayLabel,
  tools,
  initBuiltinTools,
  wrapAsPassthrough,
  registerProviderTools,
  syncExternalTools,
} from '@/tools/registry.js';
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
export { evaluateToolApproval } from '@/utils/permissions/index.js';
