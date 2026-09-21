/**
 * Lucky-bridge plugin — carries one "open this session" request from lucky's
 * backend to the dsh web UI.
 *
 * The request cannot ride dsh's forwarded-event allowlist (a closed set that
 * no out-of-repo plugin can extend), and a client-face plugin holds no private
 * channel to its own host face, so the bridge uses the one seam both halves can
 * reach: a named route on dsh's own web server. The backend records a pending
 * session id here; the browser half (client.js, loaded by dsh's `dsh.client`
 * entry) polls the route take-and-clear and calls `ctx.uiWorkspace.openSession`
 * on the id it receives. Nothing is exposed to the page for an outside caller
 * to invoke, and no navigation state is persisted.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import z from '@deepseek-ai/schemastery'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-bridge'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['webServer'] as const

/** Plugin configuration schema (no options — the bridge holds no settings). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** Route the browser half polls; both halves carry this path. */
const ROUTE = '/lucky/session-open'

/** A request nobody claimed within this window is dropped — a click must not
 *  navigate a page that only manages to boot minutes later. */
const PENDING_TTL_MS = 30_000

/** One unclaimed navigation request. */
interface PendingOpen {
  sessionId: string
  at: number
}

/** Bridge ctx service — the backend API routes' access point. */
export class LuckyBridgeService extends Service {
  private pending: PendingOpen | null = null

  constructor(ctx: Context) {
    super(ctx, 'luckyBridge')
  }

  /** Record the session the next poll should open. A second call before that
   *  poll replaces the first: the user's latest click is the intent. */
  setPending(sessionId: string): void {
    this.pending = { sessionId, at: Date.now() }
  }

  /** Hand the pending session id to one caller and clear it, so no later poll
   *  can reopen the same session. An expired or absent request reads as empty. */
  takePending(): string | null {
    const held = this.pending
    this.pending = null
    if (held === null || Date.now() - held.at > PENDING_TTL_MS) return null
    return held.sessionId
  }
}

/** Answer one request with a JSON body and own the response lifecycle. */
function reply(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Mount the take-and-clear route and publish the `luckyBridge` service. */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  const service = new LuckyBridgeService(ctx)
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: (req: IncomingMessage, res: ServerResponse) => {
        // On dsh's own web server, so it takes dsh's fence like every route
        // under /api: the connection gate 403s a foreign Host/Origin and 401s
        // a caller with no browser session cookie. The value here is a pending
        // navigation id, but a route that answers a page the user never opened
        // is not one to leave open.
        const gate = ctx.get('connection') as
          | { requestRejection(request: IncomingMessage): number | undefined }
          | undefined
        if (gate === undefined) {
          reply(res, 503, { error: 'connection gate unavailable' })
          return
        }
        const rejection = gate.requestRejection(req)
        if (rejection !== undefined) {
          reply(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' })
          return
        }
        if (req.method !== 'GET') {
          reply(res, 405, { error: 'method not allowed' })
          return
        }
        reply(res, 200, { sessionId: service.takePending() })
      },
    }),
  )
}
