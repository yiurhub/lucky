/**
 * Lucky commands plugin — the one registration entry for lucky's slash
 * commands. Registration is dsh-native: the package's browser half
 * (`client.js`, declared via `dsh.client`) registers each command once on
 * dsh's own command UI with its label, description and icon, and applying it
 * posts to the gateway's HTTP door. Each command's code lives in its
 * capability package — `/voice` in @lucky/dsh-gateway, tools-style: the
 * declaration sits where the body runs — which also executes it on the
 * adapters' inbound text. The host half carries no behavior of its own: it
 * publishes the lucky API origin into the boot document (dsh's own
 * index-injection table) so the browser half can reach the gateway.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import z from '@deepseek-ai/schemastery'
import { getApiPort } from '@lucky/settings/store.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-commands'

/** Plugin configuration schema (no options — the commands carry their rows). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** Host plugin body — no host-side behavior of its own: it publishes the
 *  lucky API origin into the boot document (dsh's own index-injection table)
 *  so the browser half can reach the gateway's HTTP door. */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: '__LUCKY_API__', value: `http://127.0.0.1:${getApiPort()}` })
  })
}

