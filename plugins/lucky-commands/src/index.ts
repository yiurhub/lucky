/**
 * Lucky-commands plugin — registers lucky's own slash commands on the dsh
 * command registry (`ctx.commands`), the one table the composed UI's input
 * trigger, completion hints, and argument validation all read. Scope layering
 * keeps precedence right across loop kinds: an agent-realm registration (the
 * web profile's preset composition mounts the upstream `command-compact`
 * inside each agent world) shadows this global row for that agent, so
 * dsh-native sessions compact through the upstream seam while lucky-engine
 * sessions fall through to the lucky driver here. The compaction transaction
 * itself stays in lucky's own bridge (`src/dsh/compaction.ts`) — this plugin
 * owns only the command surface.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import z from '@deepseek-ai/schemastery'
import logger from 'lucky/dist/utils/logger.js'

const log = logger('lucky-commands-plugin')

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-commands'

/** The registry must be composed before any registration. */
export const inject = ['commands'] as const

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** Upstream usage text — argument-free compact, byte-parity with the dsh
 *  command so the shared composer behaves identically across loop kinds. */
const USAGE = 'Usage: /compact (no arguments)'

/** Upstream busy wording — compaction can never run against a live turn. */
const BUSY =
  'Compaction is unavailable because this process has an active compaction, or the agent is not idle.'

/** Execute one argument-free manual compaction on the invoking agent. */
async function executeCompact(invocation: CommandInvocation): Promise<CommandResult> {
  const { agent, rawInput, signal } = invocation
  if (rawInput.trim().length > 0) return { kind: 'error', text: USAGE }
  if (signal.aborted) return { kind: 'error', text: 'Compaction cancelled.' }
  if (agent.status === 'running') return { kind: 'error', text: BUSY }
  try {
    // The lucky manual-compaction driver: acquires the in-process compression
    // lock, summarizes via the session's own model, and commits the result as
    // an upstream compaction transaction on the dsh log. Loaded lazily so the
    // registry row mounts even when the driver's module is absent.
    const { compactSession } = await import('lucky/dist/agents/coordinator/compact.js')
    const result = await compactSession(String(agent.id))
    const text = result.text
    if (text.startsWith('Compaction failed:')) {
      return { kind: 'error', text: text.replace(/^Compaction failed:\s*/, '') }
    }
    if (text.startsWith('Not enough messages')) {
      // Not a failure — the session has no compactable history yet.
      return { kind: 'success', text: 'No compactable history yet.' }
    }
    return { kind: 'success', text }
  } catch (error: unknown) {
    if (signal.aborted) return { kind: 'error', text: 'Compaction cancelled.' }
    const message = error instanceof Error ? error.message : String(error)
    log.warn({ err: message, sid: String(agent.id) }, 'manual compact command failed')
    return { kind: 'error', text: message }
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Registers the
 * global `/compact` row; the drain yield quiesces in-flight handler promises
 * before a reload lets new invocations in (upstream command lifecycle shape).
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  const active = new Set<Promise<CommandResult>>()
  const handler = (invocation: CommandInvocation): Promise<CommandResult> => {
    const operation = executeCompact(invocation)
    active.add(operation)
    const retire = (): void => { active.delete(operation) }
    // Both branches retire without rethrowing, so the derived observer promise
    // cannot become an unhandled mirror of an expected handler rejection.
    void operation.then(retire, retire)
    return operation
  }

  ctx.effect(function* () {
    // Yield drain before registration: composite teardown is LIFO, so no new
    // invocation can enter while already-started handler promises quiesce.
    yield async () => { await Promise.allSettled(active) }
    yield ctx.commands.register({
      name: 'compact',
      description: 'Compact older conversation history',
      handler,
    })
  }, 'lucky-commands lifecycle')
}
