/** The Live2D model tree, served to the renderer over loopback.
 *
 *  The backend owns *which* manifest a model id resolves to, but the files
 *  themselves already exist on this machine — the desktop shell reads the same
 *  `~/.lucky/live2d/` tree the backend does. When the shell is pointed at a
 *  remote backend, streaming the moc3 and the 4K textures back over that link
 *  is what made first paint take a minute on a thin uplink; serving them from
 *  localhost instead costs a loopback copy.
 *
 *  A plain HTTP server rather than the app scheme: the model loads inside a
 *  document whose origin may be the remote web app, and an http loopback URL is
 *  the one kind every origin can fetch without a scheme-privilege negotiation.
 *  Bound to 127.0.0.1 with a random port, so nothing is exposed off-box. */
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { scope } from './log.js'

const log = scope('local-live2d')

/** The tree the backend also serves: `~/.lucky/live2d`. */
const MODEL_ROOT = join(homedir(), '.lucky', 'live2d')

const MIME: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.moc3': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
}

let running: { server: Server; url: string } | null = null

/** Start (once) and return the loopback origin, or null when this machine has
 *  no model tree to serve — the caller then keeps the backend's URL. */
export async function startLocalLive2d(): Promise<string | null> {
  if (running !== null) return running.url
  if (!existsSync(MODEL_ROOT)) {
    log.info(`no model tree at ${MODEL_ROOT}; keeping the backend URL`)
    return null
  }
  const root = resolve(MODEL_ROOT)
  const server = createServer((req, res) => { serve(req, res, root) })
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    // Port 0: the OS picks a free one, so two shells never collide on a fixed
    // port and nothing has to be reserved for this feature.
    server.listen(0, '127.0.0.1', () => { done() })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    return null
  }
  const url = `http://127.0.0.1:${address.port}`
  running = { server, url }
  log.info(`${url} → ${root}`)
  return url
}

export function stopLocalLive2d(): void {
  running?.server.close()
  running = null
}

function serve(req: IncomingMessage, res: ServerResponse, root: string): void {
  // The model document may be the remote web app, so every response is
  // cross-origin: allow it. Loopback + no credentials means there is nothing
  // here to leak beyond files this machine already owns.
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, headers)
    res.end()
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, headers)
    res.end()
    return
  }
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
  } catch {
    res.writeHead(400, headers)
    res.end()
    return
  }
  // `resolve` normalizes `..`, so containment is a prefix test on the root.
  const target = resolve(root, '.' + pathname)
  if (target !== root && !target.startsWith(root + sep)) {
    res.writeHead(403, headers)
    res.end()
    return
  }
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(target)
  } catch {
    res.writeHead(404, headers)
    res.end()
    return
  }
  if (!stat.isFile()) {
    res.writeHead(404, headers)
    res.end()
    return
  }
  res.writeHead(200, {
    ...headers,
    'Content-Type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': String(stat.size),
    // Content-addressed by path and unchanged while a stage loads, so the
    // renderer may cache textures across remounts instead of refetching them.
    'Cache-Control': 'public, max-age=31536000, immutable',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(target)
  stream.on('error', () => { res.destroy() })
  stream.pipe(res)
}
