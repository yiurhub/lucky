/**
 * Lucky commands plugin — every lucky slash command on dsh's own command
 * registry (`ctx.commands`), which resolves the line off-model and never opens
 * a turn. The one registration point: the same row serves a line typed in a
 * chat (a gateway turn rides the loop's command gate) and one typed in the
 * console, and no caller parses anything.
 *
 * A new command is a module beside `voice.ts` exporting `register(ctx)`,
 * listed in `COMMANDS` below — never a plugin of its own.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import * as voice from './voice.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-commands'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['commands'] as const

/** Plugin configuration schema (no options — the commands carry the rows). */
export const Config = z.object({})

/** Every command this plugin registers. */
const COMMANDS: Array<(ctx: Context) => void> = [voice.register]

/**
 * Plugin apply function — called by dsh when the bundle loads. A command that
 * cannot register (a name dsh or another plugin already owns) is logged and
 * the rest still land.
 */
export function apply(ctx: Context): void {
  for (const register of COMMANDS) {
    try {
      register(ctx)
    } catch (error: unknown) {
      ctx.logger.warn(`command registration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
