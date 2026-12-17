/**
 * dsh adapter for lucky's engine-neutral remote URL + browser-auth seam
 * (`ctx.remoteUrl`).
 *
 * Lucky only calls and displays the results; the dsh implementation reuses
 * dsh's own URL token design: `webserver/entry-url` answered by dsh's
 * authentication-token provider with `connection.authenticatedUrl(baseUrl)`
 * for the tokened URL, dsh's already-registered `webserver/request` token
 * exchange to mint the signed session cookie (forwarded over loopback with
 * the caller's own Host header so the cookie is bound to lucky's authority),
 * and dsh's `connection.authentication` verifier for cookie checks. Another
 * agent adapter can publish the same service with whatever token scheme it
 * uses.
 */

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { WebEntryUrl } from '@deepseek-ai/dsh-host-webserver'
import type {
  AgentAuthRequest,
  AgentAuthResponse,
  AgentRemoteUrlService,
} from '@lucky/agent-contract'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-remote-url'

/** dsh's web server owns the entry-url contribution point; connection carries
 *  the browser-session verifier the token provider registers into. */
export const inject = ['webServer', 'connection', 'connection.authentication'] as const

interface ConnectionAuthLike {
  authenticate(request: { headers: AgentAuthRequest['headers']; signal?: AbortSignal }): { peer?: unknown } | { rejection: number }
}

function headerOf(headers: AgentAuthRequest['headers'], name: string): string | undefined {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined
  }
  const record = headers as Record<string, string | readonly string[] | undefined>
  const value = record[name] ?? record[name.toLowerCase()]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.join('; ')
  return undefined
}

function normalizeHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

class DshRemoteUrl extends Service implements AgentRemoteUrlService {
  constructor(ctx: Context) {
    super(ctx, 'remoteUrl')
  }

  entryUrl(baseUrl?: string): string | null {
    const webServer = this.ctx.webServer
    const entries: WebEntryUrl[] = []
    this.ctx.emit(webServer, 'webserver/entry-url', baseUrl ?? webServer.getOrigin(), entries)
    const entry = entries.find(e => e.open) ?? entries.at(0)
    return entry ? entry.url : null
  }

  authenticatedUrl(baseUrl: string): string | null {
    const url = this.entryUrl(baseUrl)
    if (url === null) return null
    try {
      return new URL(url).searchParams.has('token') ? url : null
    } catch {
      return null
    }
  }

  isAuthenticated(request: AgentAuthRequest): boolean {
    const auth = this.authentication()
    if (auth === undefined) return false
    try {
      const admission = auth.authenticate({
        headers: request.headers,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
      return 'peer' in admission && admission.peer !== undefined
    } catch {
      return false
    }
  }

  async authorizeIndex(request: AgentAuthRequest, response: AgentAuthResponse): Promise<boolean> {
    const url = new URL(request.url ?? '/', 'http://dsh.invalid')
    if (!url.searchParams.has('token')) {
      if (this.isAuthenticated(request)) return true
      writeRefusal(request, response, 401)
      return false
    }
    // No token provider composed → fail closed instead of forwarding to a
    // plain (unauthenticated) dsh entry.
    if (this.authenticatedUrl('http://127.0.0.1') === null) {
      writeRefusal(request, response, 503, 'lucky web authentication unavailable\n')
      return false
    }
    const host = headerOf(request.headers, 'host')
    if (host === undefined) {
      writeRefusal(request, response, 401)
      return false
    }
    try {
      const relayed = await this.forwardIndexExchange(url.pathname + url.search, host, headerOf(request.headers, 'cookie'))
      response.writeHead(relayed.status, relayed.headers)
      response.end(request.method === 'HEAD' ? undefined : relayed.body)
      return false
    } catch (e) {
      this.logger().warn('lucky web token exchange failed', e)
      writeRefusal(request, response, 503, 'lucky web authentication unavailable\n')
      return false
    }
  }

  private authentication(): ConnectionAuthLike | undefined {
    const ctx = this.ctx as unknown as {
      get?: (name: string) => unknown
      connection?: { authentication?: unknown }
    }
    return (ctx.get?.('connection.authentication') ?? ctx.connection?.authentication) as ConnectionAuthLike | undefined
  }

  private logger(): { warn: (...args: unknown[]) => void } {
    const ctx = this.ctx as unknown as { logger?: { warn: (...args: unknown[]) => void } }
    return ctx.logger ?? { warn: (...args) => { console.warn(...args) } }
  }

  /** Send the token-exchange request through dsh's own webServer so its
   *  authentication-token row validates the launch token, checks the login
   *  ledger and writes the authority-bound Set-Cookie + 303 itself. */
  private forwardIndexExchange(
    path: string,
    host: string,
    cookie: string | undefined,
  ): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
    const webServer = this.ctx.webServer
    const port = webServer.port
    if (port === undefined || port <= 0) return Promise.reject(new Error('dsh webServer has no port'))
    const options = {
      host: webServer.host,
      port,
      method: 'GET',
      path,
      headers: {
        host,
        ...(cookie === undefined ? {} : { cookie }),
      },
    }
    return new Promise((resolve, reject) => {
      const send = webServer.protocol === 'https:' ? httpsRequest : httpRequest
      const req = send(options, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 500,
            headers: normalizeHeaders(res.headers),
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      })
      req.on('error', reject)
      req.end()
    })
  }
}

function writeRefusal(
  request: AgentAuthRequest,
  response: AgentAuthResponse,
  status: 401 | 503,
  body?: string,
): void {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' })
  response.end(request.method === 'HEAD'
    ? undefined
    : body ?? 'lucky web authentication required; reopen the URL printed by lucky web.\n')
}

/** Plugin apply function — publishes the dsh-backed remote URL + auth seam. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    new DshRemoteUrl(ctx)
    return () => {}
  }, 'lucky-remote-url.apply()')
}
