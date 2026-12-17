/** Browser-session auth for lucky's web head — the same token-URL → signed
 *  cookie design dsh's own web surface uses, delegated to the connected
 *  agent's adapter (`ctx.remoteUrl`). Only the web head is gated; the
 *  backend port stays the local desktop's API. Documents and `/api/*` require
 *  the session cookie, static assets stay anonymous and the root accepts the
 *  `?token=` exchange. */
import type { MiddlewareHandler } from 'hono'
import { getAgentContextSync } from '@lucky/agent-runtime'
import type { AgentAuthRequest, AgentAuthResponse, AgentRemoteUrlService } from '@lucky/agent-contract'

/** Documents that carry the application (and the API is the data behind them). */
const DOCUMENT_PATHS = new Set(['/', '/index.html', '/ask.html', '/approval.html'])

interface CollectedResponse {
  status: number
  headers: Record<string, string | string[]>
  body: string | undefined
}

function remoteUrlService(): AgentRemoteUrlService | undefined {
  try {
    return getAgentContextSync()?.remoteUrl
  } catch {
    return undefined
  }
}

function requestOf(c: Parameters<MiddlewareHandler>[0]): AgentAuthRequest {
  return {
    method: c.req.method,
    url: c.req.url,
    headers: c.req.raw.headers,
    signal: c.req.raw.signal,
  }
}

function collector(): { response: AgentAuthResponse; result: CollectedResponse } {
  const result: CollectedResponse = { status: 401, headers: {}, body: undefined }
  const response: AgentAuthResponse = {
    writeHead(status, headers = {}) {
      result.status = status
      result.headers = headers
    },
    end(body) {
      result.body = body
    },
  }
  return { response, result }
}

function toResponse(result: CollectedResponse): Response {
  const headers = new Headers()
  for (const [name, value] of Object.entries(result.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  return new Response(result.body ?? null, { status: result.status, headers })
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

export function webAuthMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const pathname = new URL(c.req.url).pathname
    const isDocument = DOCUMENT_PATHS.has(pathname)
    const isApi = pathname === '/api' || pathname.startsWith('/api/')
    if (!isDocument && !isApi) return next()
    const svc = remoteUrlService()
    if (svc === undefined) {
      return isApi
        ? c.json({ error: 'authentication unavailable' }, 503)
        : c.text('lucky web authentication unavailable\n', 503)
    }
    const request = requestOf(c)
    if (isDocument) {
      const { response, result } = collector()
      let allowed = false
      try {
        allowed = await svc.authorizeIndex(request, response)
      } catch {
        return c.text('lucky web authentication unavailable\n', 503)
      }
      if (allowed) return next()
      return toResponse(result)
    }
    if (!svc.isAuthenticated(request)) return c.json({ error: 'authentication required' }, 401)
    return next()
  }
}
