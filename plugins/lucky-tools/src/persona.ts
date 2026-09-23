/**
 * Persona tools — dsh-native registration of lucky's `edit_persona`. The tool
 * itself lives in `@lucky/persona` (`src/edit-persona.tool.ts`), declared there
 * so this host-side module can read it; the row is that const projected through
 * the shared `mountToolSet` in `@lucky/tools` (`src/dsh.ts`), like lucky's
 * other tools. It mounts as a child fiber of this package's aggregate row.
 *
 * Registration is what makes a tool model-visible, so the settings toggle is
 * applied here rather than on a request: a tool disabled in ~/.lucky/tools.json
 * is simply not registered, and the tools route pushes a re-sync through the
 * bridge service on every toggle.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { editPersonaTool } from '@lucky/persona/edit-persona.tool.js'
import { mountToolSet } from '@lucky/tools/dsh.js'

/** Child-plugin name — this module's own identity, not a package. */
export const name = '@lucky/dsh-tools/persona'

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
  mountToolSet(ctx, { service: 'luckyToolPersona', tools: [editPersonaTool], label: 'lucky-tools.persona' })
}
