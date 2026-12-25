/** The provider-layer RPC endpoint the client Remote stack speaks: one
 *  method-call transport (`/api/<namespace>/<method>`) using dsh's Typert
 *  wire envelope, dispatching to the provider-layer handlers. No REST
 *  resources, no OpenAPI; the agent implementation stays behind the contract. */
import { errorMessage } from '@lucky/util-core/errors.js'
import { REMOTE_NAMESPACES } from '@lucky/agent-contract/remote.js'
import { handlers } from './handlers.js'
import { handlers as chatHandlers } from '@lucky/api-server/rpc/chat.js'
import { handlers as coreHandlers } from './core.js'
import { handlers as mediaHandlers } from './media.js'
import { handlers as orgHandlers } from './org.js'
import { handlers as sessionHandlers } from './session.js'

const allHandlers: Record<string, (input: Record<string, unknown>) => unknown> = {
  ...handlers,
  ...chatHandlers,
  ...coreHandlers,
  ...mediaHandlers,
  ...orgHandlers,
  ...sessionHandlers,
}

const known = new Set(
  REMOTE_NAMESPACES.flatMap(ns => ns.methods.map(method => `${ns.namespace}.${method}`)),
)

/** Dispatch one RPC request carrying dsh's Typert wire envelope
 *  `{ rpcId, payload: { args: { input } } }` and answer with the matching
 *  `server-response` envelope. */
export async function dispatchRpc(request: Request): Promise<Response> {
  const segments = new URL(request.url).pathname.split('/')
  const endpoint = `${segments[2] ?? ''}.${segments[3] ?? ''}`
  if (!known.has(endpoint)) return Response.json({ error: 'not found' }, { status: 404 })
  const raw = await request.json().catch(() => ({}))
  const body = (raw !== null && typeof raw === 'object' ? raw : {}) as {
    rpcId?: unknown
    payload?: { args?: { input?: unknown } }
  }
  const rpcId = typeof body.rpcId === 'string' ? body.rpcId : ''
  const input = body.payload?.args?.input
  const inputObject = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {}
  try {
    const handler = allHandlers[endpoint]
    if (handler === undefined) throw new Error(`unknown method: ${endpoint}`)
    const value = await handler(inputObject)
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
  } catch (e) {
    return Response.json({
      type: 'server-response',
      rpcId,
      result: { ok: false, error: { code: 'gateway/internal', message: e instanceof Error ? e.message : String(e), details: {} } },
    })
  }
}
