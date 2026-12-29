/** dsh's agent-runtime provider: the default engine, mapped onto the
 *  engine-neutral contract. Everything dsh-specific stops here; the rest of
 *  lucky reads `@lucky/agent-runtime`. */

import type {
  AgentContext,
  AgentRuntimeProvider,
  AgentRuntimeStartOptions,
  AgentTurnsService,
} from '@lucky/agent-contract'
import { createMessage } from '@deepseek-ai/dsh-llm'
import { createDshUpdateProvider } from './updates.js'
import * as loop from './loop.js'
import {
  getDshContextSync,
  getDshHostState,
  restartDshHost,
  setDshBootHook,
  shutdownDshHost,
  startDshHost,
} from './host.js'

/** dsh's turn surface: the native agent driver, exposed through the contract. */
const TURNS: AgentTurnsService = {
  invoke: (prompt, options) => loop.invoke(prompt, options),
  ensure: (sessionId, options) => loop.ensureDshAgent(sessionId, options),
  async notify(sessionId, text) {
    const parent = await loop.ensureDshAgent(sessionId, {})
    parent?.inject(
      createMessage({
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }) as never,
    )
  },
  resolvePark: (sessionId, verdict) => loop.resolvePark(sessionId, verdict),
  isChatDriven: sessionId => loop.isChatDrivenSession(sessionId),
  dispose: (sessionId) => { loop.disposeDshTwin(sessionId) },
  attach: (sessionId, signal) => loop.attachSessionFrames(sessionId, signal),
}

/** Create the dsh provider. The boot hook is re-run by the host supervisor on
 *  every boot, so a restarted tree is wired exactly like the first one. */
export function createProvider(): AgentRuntimeProvider {
  return {
    id: 'dsh',
    async start(options?: AgentRuntimeStartOptions): Promise<void> {
      setDshBootHook(async () => {
        await options?.bootHook?.(getDshContextSync() as unknown as AgentContext)
      })
      await startDshHost()
    },
    stop: () => shutdownDshHost(),
    restart: () => restartDshHost(),
    info() {
      const state = getDshHostState()
      return {
        id: 'dsh',
        version: state.version ?? 'unknown',
        generation: state.generation,
        ready: state.ready,
        port: state.port,
        authUrl: state.authUrl,
      }
    },
    context() {
      return getDshContextSync() as unknown as AgentContext | undefined
    },
    turns() {
      return getDshContextSync() === undefined ? undefined : TURNS
    },
    updates: createDshUpdateProvider(),
  }
}
