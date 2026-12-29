/** The one accessor lucky's modules use to reach the agent engine. The engine
 *  is an adapter selected by config (`agent.runtime`), not a fixed dependency:
 *  "dsh" maps to lucky's dsh provider, any other value names an installed
 *  package whose `createProvider()` returns the same protocol. The provider —
 *  not lucky — owns everything engine-specific. */

import {
  assertAgentContext,
  type AgentContext,
  type AgentRuntimeInfo,
  type AgentRuntimeProvider,
  type AgentRuntimeStartOptions,
  type AgentTurnsService,
  type AgentUpdateProvider,
} from '@lucky/agent-contract'
import { bus, EVENTS } from '@lucky/events'
import { loadConfig } from '@lucky/settings/store.js'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('agent-runtime')

/** Built-in adapter ids. Any other configured value is imported as a package
 *  name (an external engine adapter). */
const BUILTIN_PROVIDERS: Readonly<Record<string, string>> = {
  dsh: '@lucky/dsh-core/runtime-provider.js',
}

/** Built-in adapters' command heads. Any other configured value names a
 *  package whose own `runHead(argv)` serves the launcher's non-serve modes. */
const BUILTIN_CLI_HEADS: Readonly<Record<string, string>> = {
  dsh: '@lucky/dsh-core/cli-head.js',
}

const RUNTIME_GLOBAL = Symbol.for('lucky.agentRuntime')
interface RuntimeSlot {
  provider?: AgentRuntimeProvider
  starting?: Promise<void>
  info: AgentRuntimeInfo
}
const slot = ((globalThis as Record<symbol, RuntimeSlot | undefined>)[RUNTIME_GLOBAL] ??= {
  info: { id: 'none', version: 'unknown', generation: 0, ready: false, port: null, authUrl: null },
})

/** Start (or return the already-started) configured engine adapter. The boot
 *  hook is lucky's post-boot wiring and is re-run by the provider on every
 *  reboot. */
export async function startAgentRuntime(options: AgentRuntimeStartOptions = {}): Promise<AgentRuntimeInfo> {
  if (slot.starting) {
    await slot.starting
    return slot.info
  }
  slot.starting = (async () => {
    const id = loadConfig().agent.runtime
    const specifier = BUILTIN_PROVIDERS[id] ?? id
    const module = (await import(specifier)) as { createProvider?: () => AgentRuntimeProvider }
    if (typeof module.createProvider !== 'function') {
      throw new Error(`agent runtime "${id}" does not export createProvider()`)
    }
    const provider = module.createProvider()
    slot.provider = provider
    await provider.start(options)
    const context = provider.context()
    if (!context) throw new Error(`agent runtime "${provider.id}" started without a service tree`)
    assertAgentContext(context)
    slot.info = provider.info()
    log.info({ id: provider.id, version: slot.info.version }, 'agent runtime ready')
    bus.emit(EVENTS.AGENT_RUNTIME_CHANGED)
  })()
    .catch((e: unknown) => {
      slot.provider = undefined
      throw e
    })
    .finally(() => {
      slot.starting = undefined
    })
  await slot.starting
  return slot.info
}

/** The live service tree. A boot in flight is awaited only when the tree is
 *  not published yet — the boot hook itself runs while `start()` is still
 *  pending and must be able to read the tree it was just handed. */
export async function getAgentContext(): Promise<AgentContext> {
  const published = slot.provider?.context()
  if (published) return published
  if (slot.starting) await slot.starting
  const context = slot.provider?.context()
  if (!context) throw new Error('agent runtime is not ready')
  return context
}

/** The live service tree without waiting — undefined while booting/down. */
export function getAgentContextSync(): AgentContext | undefined {
  return slot.provider?.context()
}

/** The engine's turn surface, after any boot in flight settles. */
export async function getAgentTurns(): Promise<AgentTurnsService> {
  const published = slot.provider?.turns()
  if (published) return published
  if (slot.starting) await slot.starting
  const turns = slot.provider?.turns()
  if (!turns) throw new Error('agent runtime has no turn surface')
  return turns
}

/** The turn surface without waiting — undefined while booting/down. */
export function getAgentTurnsSync(): AgentTurnsService | undefined {
  return slot.provider?.turns()
}

/** Whether the engine reports itself ready (the same latch the routes read). */
export function isAgentRuntimeReady(): boolean {
  return slot.provider?.info().ready === true
}

/** Current engine state; a stable null-info before the first boot. */
export function getAgentRuntimeInfo(): AgentRuntimeInfo {
  return slot.provider?.info() ?? slot.info
}

/** The configured engine adapter's own update provider, when it exposes one. */
export function getAgentUpdateProvider(): AgentUpdateProvider | undefined {
  return slot.provider?.updates
}

/** Cap one adapter's teardown so a wedged engine cannot trap the shell's quit
 *  handoff; the adapter itself owns how it stops (dsh uses its own
 *  runProfile shutdown controller's 5s forced-exit bound). */
const STOP_WAIT_MS = 2_000

export async function stopAgentRuntime(): Promise<void> {
  const provider = slot.provider
  if (provider) {
    let timer: NodeJS.Timeout | undefined
    const stop = provider.stop().catch((e: unknown) => {
      log.warn({ err: errorMessage(e) }, 'agent runtime stop failed')
    })
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_WAIT_MS)
      timer.unref()
    })
    await Promise.race([stop, timedOut])
    if (timer !== undefined) clearTimeout(timer)
    slot.info = { ...slot.info, ready: false }
  }
  bus.emit(EVENTS.AGENT_RUNTIME_CHANGED)
}

export async function restartAgentRuntime(): Promise<void> {
  const provider = slot.provider
  if (!provider) throw new Error('agent runtime is not started')
  await provider.restart()
  slot.info = provider.info()
  bus.emit(EVENTS.AGENT_RUNTIME_CHANGED)
}

/** Log a failed start with the engine's own message; the callers decide
 *  whether the failure is fatal (the boot phase treats it as fatal). */
export function describeAgentRuntimeFailure(e: unknown): string {
  return `agent runtime boot failed: ${errorMessage(e)}`
}

/** Dispatch the launcher's non-serve command modes to the configured agent
 *  adapter's own CLI head. No lucky service boots on this path. */
export async function runAgentCliHead(argv: readonly string[]): Promise<void> {
  const id = loadConfig().agent.runtime
  const specifier = BUILTIN_CLI_HEADS[id] ?? id
  const module = (await import(specifier)) as { runHead?: (argv: readonly string[]) => Promise<void> }
  if (typeof module.runHead !== 'function') {
    throw new Error(`agent runtime "${id}" does not export a CLI head (runHead)`)
  }
  await module.runHead(argv)
}
