/**
 * Lucky-tools plugin — lucky's tool pool on dsh's own `ctx.tools` registry.
 * The one registration point: every tool any tree declares is projected here
 * through the shared `mountToolSet` (`@lucky/tools`, `src/dsh.ts`), and each
 * module below is one dsh-shaped child fiber that owns its `ctx.tools` rows.
 *
 * A new tool is a module beside the ones below — declaring which const it
 * projects and under which service — never a plugin of its own. The tool
 * itself stays in its owning package (`@lucky/mcp`, `@lucky/persona`,
 * `@lucky/live2d`), so the backend and the renderer read the same declaration.
 *
 * Names already registered by a dsh-shipped tool (read/write/edit from
 * tool-fs, bash from tool-bash, …) are left alone by the children —
 * `ctx.tools.register` throws on duplicates within one layer, and the
 * dsh-native definition keeps the slot.
 */
import type { Context, Plugin } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import * as toolMcp from './mcp.js'
import * as toolPersona from './persona.js'
import * as toolLive2d from './live2d.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const

/** Plugin configuration schema (no options — the children carry the rows). */
export const Config = z.object({})

/** Every per-tool plugin this aggregate mounts (mount = register order). */
const TOOL_PLUGINS: Plugin[] = [toolMcp, toolPersona, toolLive2d]

/** Mount one child plugin; a failure is contained and logged, never fatal. */
function mount(ctx: Context, plugin: Plugin): void {
  Promise.resolve(ctx.plugin(plugin, {})).catch((error: unknown) => {
    ctx.logger.warn(`tool plugin mount failed: ${error instanceof Error ? error.message : String(error)}`)
  })
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Mounts every
 * per-tool plugin as a child fiber; each child's disposal (this fiber's
 * disposal) unregisters its tools.
 */
export function apply(ctx: Context): void {
  for (const plugin of TOOL_PLUGINS) mount(ctx, plugin)
}
