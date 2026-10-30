/** Compatibility surface. Turns run on the configured agent runtime through
 *  the agent contract; everything here delegates to it. */
import type { AgentInvokeOptions } from '@lucky/agent-contract'
import { getAgentTurns, getAgentTurnsSync } from '@lucky/agent-runtime'
import { isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { IResponseMessage } from './wire.js'
export { isAgentRuntimeReady as isAgentInitialized }
export type InvokeOptions = AgentInvokeOptions

/** Run one turn on the configured engine. */
export async function invoke(
  prompt: string,
  options: InvokeOptions,
): Promise<string | AsyncGenerator<IResponseMessage>> {
  const result = await (await getAgentTurns()).invoke(prompt, options)
  return result as string | AsyncGenerator<IResponseMessage>
}

/** Establish the session's live agent (resume else create). */
export async function ensureDshAgent(
  sessionId: string,
  options: { cwd?: string; unattended?: boolean; chat?: boolean } = {},
): Promise<unknown> {
  return (await getAgentTurns()).ensure(sessionId, options)
}

/** Resolve an interactive park with the client's verdict. */
export function resolvePark(sessionId: string, verdict: unknown): boolean {
  return getAgentTurnsSync()?.resolvePark(sessionId, verdict) ?? false
}

/** Whether this session's turns are driven by lucky's interactive chat. */
export function isChatDrivenSession(sessionId: string): boolean {
  return getAgentTurnsSync()?.isChatDriven(sessionId) ?? false
}

/** Kept as an awaitable no-op: callers init the agent before first turn and
 *  the configured runtime boots in the `dsh` phase. */
export async function initAgent(): Promise<void> {}

export function agentReady(): boolean {
  return isAgentRuntimeReady()
}

// Core surface — state, registry, mode.
export { evaluateToolApproval } from '@lucky/permissions'

export * from './registry.js'
export * from './state.js'
export * from './mode-store.js'
export * from './wire.js'
export * from './query/types.js'
