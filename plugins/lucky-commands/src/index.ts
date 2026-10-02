/**
 * Lucky commands plugin — the home of lucky's slash commands' code, and the
 * host half of the row dsh loads. Registration is dsh-native and lives where
 * dsh puts it: the command's browser half (`client.js`, declared via
 * `dsh.client`) registers it once on dsh's own command UI with its label,
 * description and icon. The gateway's inbound dispatch and the gateway HTTP
 * door run the same executor from `voice.ts` directly — one logic, two doors.
 *
 * A new command is a module beside `voice.ts`, exported for the browser half
 * and the gateway the same way.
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

/** The command executors, for their other doors (the gateway's inbound
 *  dispatch and its HTTP route import these). */
export { runVoiceLine } from './voice.js'
export type { VoiceFace, VoiceTarget, VoiceChannelInfo, VoiceMode } from './voice.js'
