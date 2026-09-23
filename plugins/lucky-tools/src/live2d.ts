/**
 * Live2D tools — dsh-native registration. The tools themselves live in
 * `@lucky/live2d` (`src/tools.ts`), one const per tool, declared without their
 * stage dependency so this host-side module can read them; each row is that
 * const projected through the shared `mountToolSet` in `@lucky/tools`
 * (`src/dsh.ts`), like lucky's other tools.
 * The desktop renderer imports the same declarations and attaches its stage.
 * It mounts as a child fiber of this package's aggregate row.
 *
 * Registration is what makes a tool model-visible, so the settings toggle is
 * applied here rather than on a request: a tool disabled in ~/.lucky/tools.json
 * is simply not registered, and the tools route pushes a re-sync through the
 * bridge service on every toggle.
 * The pet renderer keeps executing the calls — the host-side body reports
 * that and nothing else.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LIVE2D_TOOLS } from '@lucky/live2d/tools.js'
import { mountToolSet } from '@lucky/tools/dsh.js'

/** Child-plugin name — this module's own identity, not a package. */
export const name = '@lucky/dsh-tools/live2d'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({})

export interface ResolvedConfig extends Record<string, unknown> {}

/**
 * Plugin apply function — called by dsh when the aggregate mounts this
 * plugin. Registration follows the store at apply and on every settings
 * toggle, which the tools route pushes through the bridge service.
 */
export function apply(ctx: Context, _config?: ResolvedConfig): void {
  mountToolSet(ctx, { service: 'luckyLive2dTools', tools: LIVE2D_TOOLS, label: 'lucky-tools.live2d' })
}
