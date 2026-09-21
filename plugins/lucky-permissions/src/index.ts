/**
 * Lucky-permissions plugin — the lucky rule engine (the allow/deny layers of
 * ~/.lucky/permissions.json) composed as an extra answerer at the FRONT of the
 * dsh approval waterfall. A rule claims the request in either direction: a deny
 * rule rejects before any interactive answerer, an allow rule grants without
 * one — the rule an explicit 「允许始终」 verdict persisted, so the grant
 * authority stays with that human instruction and every unruled call falls
 * through via next() to the dsh-native answerers (web approval card / escalation
 * prompt / OS provider). Permission modes are dsh's native presets — this plugin
 * carries no preset vocabulary of its own.
 *
 * The same rule reaches dsh's own approval card through this package's browser
 * half (client.js, loaded by dsh's `dsh.client` entry): dsh ships no action slot
 * on that card — its decision vocabulary is closed and its two buttons are
 * literal markup — so the half inserts one button into the rendered action row,
 * carrying dsh's own button classes, and posts the request facts to this half's
 * route, which persists exactly what the lucky approval window and the gateway
 * write for the same verdict.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { matchPermissionPattern, rememberApproval } from '@lucky/permissions'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-permissions'

/** Route the browser half posts an approved request to; both halves carry this
 *  path. */
const ROUTE = '/lucky/approval-remember'

/** Recover the raw tool arguments for a call from the session log — the
 *  approval request carries only toolName/callId, but content rules (e.g. a
 *  bash command prefix) need the arguments to match. */
function argsFor(
  agent: { session: { snapshotEvents: () => readonly unknown[] } },
  callId: string,
): Record<string, unknown> {
  try {
    const events = agent.session.snapshotEvents() as Array<{
      type: string
      data?: { callId?: string; arguments?: string }
    }>
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.type === 'tool/call' && e.data?.callId === callId) {
        return JSON.parse(e.data.arguments ?? '{}') as Record<string, unknown>
      }
    }
  } catch {
    /* unparsable args — tool-level rules still gate */
  }
  return {}
}

/** Structural face of dsh's agent registry, addressed by the session id both
 *  halves know. Kept local so the plugin needs no package edge into
 *  @deepseek-ai/dsh-agent. */
interface AgentsFace {
  get(id: string): { session: { snapshotEvents: () => readonly unknown[] } } | undefined
}

/** The arguments the approved call ran with, resolved from the session log a
 *  session id names. A session dsh no longer holds reads as none, and the rule
 *  then matches on the tool alone. */
function argsOfSession(ctx: Context, sessionId: string, callId: string): Record<string, unknown> {
  const agents = ctx.get('agents') as AgentsFace | undefined
  const agent = agents?.get(sessionId)
  return agent && callId ? argsFor(agent, callId) : {}
}

/** Answer one request with a JSON body and own the response lifecycle. */
function reply(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Read one request's JSON body. Malformed input reads as null so a probe can
 *  never take the route down. */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => {
      resolve(null)
    })
  })
}

/**
 * Plugin apply — registers the rule answerer PREPENDED to the waterfall as a
 * pure rule gate: a matching rule claims the request, every other outcome
 * delegates to the native waterfall.
 */
export function apply(ctx: Context): void {
  ctx.on(
    'approval/request',
    async (req, next) => {
      const args = req.callId ? argsFor(req.agent, req.callId) : {}
      const rule = matchPermissionPattern(req.toolName, args)
      if (rule?.behavior === 'deny') return 'rejected'
      // An allow rule is a 「不再询问」 verdict this human already gave — the
      // ask is what it spares, and dsh still executes the granted call.
      if (rule?.behavior === 'allow') return 'allowed-once'
      return next()
    },
    { prepend: true },
  )
  // The browser half's rule write, on dsh's own web server — the one seam both
  // halves reach (the same one the session bridge uses).
  ctx.inject(['webServer'], (scoped: Context) => {
    scoped.effect(() =>
      scoped.webServer.register({
        kind: 'exact',
        path: ROUTE,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          // This route writes a PERSISTENT allow rule, and it sits on the same
          // server dsh's API does — so it takes dsh's own fence: the connection
          // gate 403s a foreign Host/Origin and 401s a caller without the
          // browser session cookie. Ungated, any page the user merely visits
          // could POST here with a text/plain body (no preflight) and grant
          // every later `write`/`run_code` call a free pass. Fail closed: no
          // gate service, no write.
          const gate = (scoped.get('connection') as
            | { requestRejection(request: IncomingMessage): number | undefined }
            | undefined)
          if (gate === undefined) {
            reply(res, 503, { error: 'connection gate unavailable' })
            return
          }
          const rejection = gate.requestRejection(req)
          if (rejection !== undefined) {
            reply(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' })
            return
          }
          if (req.method !== 'POST') {
            reply(res, 405, { error: 'method not allowed' })
            return
          }
          const body = (await readJson(req)) as
            | { toolName?: unknown; callId?: unknown; sessionId?: unknown }
            | null
          const toolName = typeof body?.toolName === 'string' ? body.toolName : ''
          if (!toolName) {
            reply(res, 400, { error: 'toolName required' })
            return
          }
          const callId = typeof body?.callId === 'string' ? body.callId : ''
          const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
          rememberApproval(toolName, sessionId && callId ? argsOfSession(scoped, sessionId, callId) : {})
          reply(res, 200, { ok: true })
        },
      }),
    )
  })
}
