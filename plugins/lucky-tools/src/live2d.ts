/**
 * Live2D tools — dsh-native registration. The tools themselves live in
 * `@lucky/live2d` (`src/tools.ts`), one const per tool, declared without their
 * stage dependency so this host-side module can read them; the set is that
 * const projected through the shared `mountToolSet` (`./dsh.js`), like lucky's
 * other tools.
 * The desktop renderer imports the same declarations and attaches its stage.
 * It mounts as a child fiber of this package's aggregate row.
 *
 * Registration is what makes a tool model-visible, so the settings toggle is
 * applied here rather than on a request: a tool disabled in the console (the
 * row's own profile setting) is simply not registered, and the catalog service
 * re-syncs every mounted set on each toggle.
 * The pet renderer keeps executing the calls — the host-side body reports
 * that and nothing else.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LIVE2D_TOOLS } from '@lucky/live2d/tools.js'
import { mountToolSet } from './dsh.js'

/** Child-plugin name — this module's own identity, not a package. */
export const name = '@lucky/dsh-tools/live2d'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools', 'toolCatalog'] as const

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({})

export interface ResolvedConfig extends Record<string, unknown> {}

/**
 * Plugin apply function — called by dsh when the aggregate mounts this
 * plugin. Registration follows the store at apply and on every settings
 * toggle, which the catalog service pushes.
 */
export function apply(ctx: Context, _config?: ResolvedConfig): void {
  mountToolSet(ctx, {
    service: 'live2dTools',
    tools: LIVE2D_TOOLS,
    label: 'lucky-tools.live2d',
    source: 'live2d',
  })
}
