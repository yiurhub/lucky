/** Browser-session auth for lucky's web head — the same token-URL → signed
 *  cookie design dsh's own web surface uses, delegated to the connected
 *  agent's adapter (`ctx.remoteUrl`). Only the web head is gated; the
 *  backend port stays the local desktop's API. Documents and `/api/*` require
 *  the session cookie, static assets stay anonymous and the root accepts the
 *  `?token=` exchange. */
import { getAgentContextSync } from '@lucky/agent-runtime'
import type { AgentAuthRequest, AgentAuthResponse, AgentRemoteUrlService } from '@lucky/agent-contract'
import type { HttpContext } from '@lucky/api-server/http.js'
import { sendJson, sendText } from '@lucky/api-server/http.js'

/** Documents that carry the application (and the API is the data behind them). */
const DOCUMENT_PATHS = new Set(['/', '/index.html', '/ask.html', '/approval.html'])

function remoteUrlService(): AgentRemoteUrlService | undefined {
  try {
    return getAgentContextSync()?.remoteUrl
  } catch {
    return undefined
  }
}

function requestOf(ctx: HttpContext): AgentAuthRequest {
  return {
    method: ctx.req.method,
    url: ctx.url.href,
    headers: ctx.req.headers,
    signal: ctx.signal,
  }
}

/** Whether a web-port HTTP request or upgrade carries an authenticated browser session. */
export function isWebAuthenticated(headers: AgentAuthRequest['headers']): boolean {
  const svc = remoteUrlService()
  if (svc === undefined) return false
  try {
    return svc.isAuthenticated({ headers })
  } catch {
    return false
  }
}

/** Gate one web-port request: documents exchange or verify the browser
 *  session, API calls require it, everything else (static assets) passes
 *  anonymously. Writes the refusal itself and returns false when refused. */
export async function authorizeWebRequest(ctx: HttpContext): Promise<boolean> {
  const { pathname } = ctx
  const isDocument = DOCUMENT_PATHS.has(pathname)
  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  if (!isDocument && !isApi) return true
  const svc = remoteUrlService()
  if (svc === undefined) {
    if (isApi) sendJson(ctx.res, 503, { error: 'authentication unavailable' })
    else sendText(ctx.res, 503, 'lucky web authentication unavailable\n')
    return false
  }
  const request = requestOf(ctx)
  if (!isDocument) {
    if (svc.isAuthenticated(request)) return true
    sendJson(ctx.res, 401, { error: 'authentication required' })
    return false
  }
  let status = 401
  let headers: Record<string, string | string[]> = {}
  let body: string | undefined
  const response: AgentAuthResponse = {
    writeHead(nextStatus, nextHeaders = {}) {
      status = nextStatus
      headers = nextHeaders
    },
    end(nextBody) {
      body = nextBody
    },
  }
  let allowed = false
  try {
    allowed = await svc.authorizeIndex(request, response)
  } catch {
    sendText(ctx.res, 503, 'lucky web authentication unavailable\n')
    return false
  }
  if (allowed) return true
  ctx.res.writeHead(status, headers)
  ctx.res.end(body ?? '')
  return false
}
