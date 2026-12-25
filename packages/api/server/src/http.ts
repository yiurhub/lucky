/** node:http plumbing shared by the API routes: request/response helpers and
 *  the tiny method+path table the server dispatches over. */
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface HttpContext {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  pathname: string
  params: Record<string, string>
  signal: AbortSignal
}

export interface HttpRoute {
  method: 'GET' | 'POST' | 'ALL'
  path: string
  handler: (ctx: HttpContext) => Promise<void> | void
}

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req as AsyncIterable<string | Buffer>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    ...headers,
  })
  res.end(body)
}

export function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  headers: Record<string, string> = {},
): void {
  const body = Buffer.from(text)
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(body.length),
    ...headers,
  })
  res.end(body)
}

export function sendBytes(
  res: ServerResponse,
  status: number,
  bytes: Uint8Array,
  headers: Record<string, string> = {},
): void {
  const body = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  res.writeHead(status, { 'Content-Length': String(body.length), ...headers })
  res.end(body)
}

export function sendEmpty(res: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  res.writeHead(status, headers)
  res.end()
}

/** Build the Web `Request` the engine-facing handlers (gateway webhooks,
 *  the RPC endpoint) take, from a node request whose body is still unread. */
export async function toWebRequest(ctx: HttpContext): Promise<Request> {
  const headers = new Headers()
  for (const [name, value] of Object.entries(ctx.req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const item of value) headers.append(name, item)
    else headers.set(name, value)
  }
  const method = ctx.req.method ?? 'GET'
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readText(ctx.req)
  return new Request(ctx.url, { method, headers, body, signal: ctx.signal })
}

async function writeChunk(res: ServerResponse, chunk: string | Uint8Array): Promise<void> {
  if (res.destroyed || res.writableEnded) throw new Error('stream closed')
  if (res.write(chunk)) return
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      res.off('drain', onDrain)
      res.off('close', onClose)
    }
    const onDrain = (): void => {
      cleanup()
      resolve()
    }
    const onClose = (): void => {
      cleanup()
      reject(new Error('stream closed'))
    }
    res.once('drain', onDrain)
    res.once('close', onClose)
  })
}

/** Pipe a Web `ReadableStream` body (a Web `Response`) onto a node response,
 *  honouring backpressure and ending the socket when done. */
export async function pipeWebStream(res: ServerResponse, stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.destroyed) {
        await reader.cancel().catch(() => {})
        return
      }
      await writeChunk(res, value)
    }
    res.end()
  } catch {
    if (!res.destroyed && !res.writableEnded) res.destroy()
  } finally {
    reader.releaseLock()
  }
}

export async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    headers[name] = value
  })
  res.writeHead(response.status, headers)
  if (response.body === null) {
    res.end()
    return
  }
  await pipeWebStream(res, response.body)
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  if (pattern === '*') return { '*': pathname }
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1)
    if (!pathname.startsWith(prefix)) return null
    return { '*': pathname.slice(prefix.length) }
  }
  const pat = pattern.split('/')
  const seg = pathname.split('/')
  if (pat.length !== seg.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < pat.length; i++) {
    const part = pat[i]
    if (part.startsWith(':')) {
      if (!seg[i]) return null
      try {
        params[part.slice(1)] = decodeURIComponent(seg[i])
      } catch {
        return null
      }
    } else if (part !== seg[i]) {
      return null
    }
  }
  return params
}

/** Run the first matching route for the request; an unmatched request gets a
 *  404 JSON error. */
export async function dispatch(ctx: HttpContext, routes: readonly HttpRoute[]): Promise<void> {
  for (const route of routes) {
    if (route.method !== 'ALL' && route.method !== ctx.req.method) continue
    const params = matchPath(route.path, ctx.pathname)
    if (params === null) continue
    ctx.params = params
    await route.handler(ctx)
    return
  }
  sendJson(ctx.res, 404, { error: 'not found' })
}
