/** The provider-layer RPC endpoint the client Remote stack speaks: one
 *  method-call transport (`/api/<namespace>/<method>`) using dsh's Typert
 *  wire envelope, dispatching to the provider-layer handlers. No REST
 *  resources, no OpenAPI; the agent implementation stays behind the contract. */
import { REMOTE_NAMESPACES } from '@lucky/agent-contract/remote.js'
import { sendJson, type HttpContext } from '@lucky/api-server/http.js'
import { handlers } from './handlers.js'
import { handlers as chatHandlers } from '@lucky/api-server/rpc/chat.js'
import { handlers as coreHandlers } from './core.js'
import { handlers as mediaHandlers } from './media.js'
import { handlers as orgHandlers } from './org.js'
import { handlers as sessionHandlers } from './session.js'

const allHandlers: Record<string, ((input: Record<string, unknown>) => unknown) | undefined> = {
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

const endpointOf = (pathname: string): string => {
  const segments = pathname.split('/')
  return `${segments[2] ?? ''}.${segments[3] ?? ''}`
}

async function answerRpc(endpoint: string, raw: unknown): Promise<{ status: number; body: unknown }> {
  if (!known.has(endpoint)) return { status: 404, body: { error: 'not found' } }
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
    return { status: 200, body: { type: 'server-response', rpcId, result: { ok: true, value } } }
  } catch (e) {
    return {
      status: 200,
      body: {
        type: 'server-response',
        rpcId,
        result: { ok: false, error: { code: 'gateway/internal', message: e instanceof Error ? e.message : String(e), details: {} } },
      },
    }
  }
}

async function readBodyText(req: HttpContext['req']): Promise<string> {
  req.setEncoding('utf8')
  let text = ''
  for await (const chunk of req as AsyncIterable<string | Buffer>) {
    text += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
  }
  return text
}

/** Dispatch one RPC request carrying dsh's Typert wire envelope
 *  `{ rpcId, payload: { args: { input } } }` and answer with the matching
 *  `server-response` envelope. */
export async function dispatchRpc(request: Request): Promise<Response> {
  const endpoint = endpointOf(new URL(request.url).pathname)
  if (!known.has(endpoint)) return Response.json({ error: 'not found' }, { status: 404 })
  const raw = await request.json().catch(() => ({}))
  const answer = await answerRpc(endpoint, raw)
  return Response.json(answer.body, { status: answer.status })
}

/** Node-HTTP fast path for the same RPC wire: reads the request body once and
 *  writes the serialized envelope directly, bypassing Web Request/Response
 *  construction and stream plumbing on every call. */
export async function handleRpcRequest(ctx: HttpContext): Promise<void> {
  const rawText = await readBodyText(ctx.req)
  let raw: unknown = {}
  try {
    raw = JSON.parse(rawText) as unknown
  } catch {
    /* unparseable body reads as an empty envelope */
  }
  const answer = await answerRpc(endpointOf(ctx.pathname), raw)
  sendJson(ctx.res, answer.status, answer.body)
}
