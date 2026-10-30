import { errorMessage } from '@lucky/util-core/errors.js'
/** dsh-side MCP pool access — pushes per-server mount specs to the
 *  `luckyMcp` service on the embedded dsh tree and pulls its snapshot.
 *  The plugin owns connections (one dsh-mcp-client row per server); this
 *  side owns only config translation and read-model queries. Contained:
 *  every failure logs and returns undefined — the chat path simply runs
 *  without MCP tools. */

import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import logger from '@lucky/util-core/logger.js'

const log = logger('mcp-dsh-bridge')

/** Structural face of the plugin's service (separate module instance —
 *  never import the plugin class across the tsx/dist boundary). */
export interface LuckyMcpFace {
  mount(specs: unknown[], force?: boolean): void
  waitIdle(): Promise<void>
  snapshot(): Array<{
    id: string
    serverName: string
    transport: string
    status: string
    error?: string
    toolNames: string[]
  }>
}

/** Resolve the plugin service, or undefined when the host is down / the
 *  row hasn't applied. Cheap once the host is ready (cached promise). */
export async function getLuckyMcp(): Promise<LuckyMcpFace | undefined> {
  try {
    if (!isAgentRuntimeReady()) return undefined
    const ctx = await getAgentContext()
    return ctx.get('luckyMcp') as LuckyMcpFace | undefined
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'luckyMcp service unavailable')
    return undefined
  }
}

/** Push a full server-set to the plugin (reconcile) and return the service
 *  so the caller can await settle. No-op when the host isn't up. */
export async function pushMcpMount(specs: unknown[], force = false): Promise<LuckyMcpFace | undefined> {
  const svc = await getLuckyMcp()
  if (!svc) return undefined
  svc.mount(specs, force)
  return svc
}
