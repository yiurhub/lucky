/**
 * Persona tools — dsh-native registration of lucky's `edit_persona`. The tool
 * itself lives in `@lucky/persona` (`src/edit-persona.tool.ts`), declared there
 * so this host-side module can read it; the row is that const projected through
 * the shared `mountToolSet` (`./dsh.js`), like lucky's other tools. It mounts
 * as a child fiber of this package's aggregate row.
 *
 * Registration is what makes a tool model-visible, so the settings toggle is
 * applied here rather than on a request: a tool disabled in the console (the
 * row's own profile setting) is simply not registered, and the catalog service
 * re-syncs every mounted set on each toggle.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { editPersonaTool } from '@lucky/persona/edit-persona.tool.js'
import { mountToolSet } from './dsh.js'

/** Child-plugin name — this module's own identity, not a package. */
export const name = '@lucky/dsh-tools/persona'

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
    service: 'personaTools',
    tools: [editPersonaTool],
    label: 'lucky-tools.persona',
    source: 'builtin',
  })
}
