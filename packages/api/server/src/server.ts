import { Server as HttpServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { serve as honoServe } from '@hono/node-server'
import { Scalar } from '@scalar/hono-api-reference'
import { Hono } from 'hono'
import { faviconPath } from '@lucky/assets'
import { getApiPort } from '@lucky/settings/store.js'
import { WEB_PORT } from '@lucky/contracts/app-config.js'
import { initCoreServices, isCoreInitialised } from '@lucky/bootstrap'
import { listSessions } from '@lucky/session/sessions.js'
import { openapiSpec } from './openapi.js'
import { corsMiddleware, compressMiddleware, slowLogMiddleware, withSlotMiddleware } from './middleware/index.js'
import logger from '@lucky/util-core/logger.js'
import { coreRouter } from './routes/core/index.js'
import { chatRouter } from './routes/chat/index.js'
import { sessionRouter } from './routes/session/index.js'
import { capabilityRouter } from './routes/capability/index.js'
import { orgRouter } from './routes/org/index.js'
import { openaiRouter } from './routes/openai/index.js'
import webRouter, { openDefaultBrowser } from './routes/core/web.js'
import { attachEventsWebSocket } from './ws-events.js'
import { initTTS } from '@lucky/tts'
import { cleanupMcpClients } from '@lucky/mcp/index.js'
import { errorMessage } from '@lucky/util-core/errors.js'

export async function serve(options: { web?: boolean; noOpen?: boolean } = {}): Promise<void> {
  // Single process + Node `worker_threads` for the heavy CPU path
  // (/usage/aggregate). CPU-bound work runs on a Node Worker that gets
  // its OWN stdio (not inherited from us), so its logs cannot leak here.
  // Hermes parity: serve boots silently — no animation, no banner; the only
  // visible surface is the one ready line printed after the socket binds.
  // Boot is the entry point's job (src/index.ts awaits initCoreServices
  // before serve()); this call is the fallback for a direct serve() entry and
  // only runs when nothing has initialised yet — otherwise the whole phase
  // list executes a second time in one process.
  if (!isCoreInitialised()) void initCoreServices()
  await initTTS()

  const sessions = await listSessions()

  const port = getApiPort()
  const app = new Hono()

  app.use('*', corsMiddleware)
  app.use('*', compressMiddleware)
  app.use('*', slowLogMiddleware)
  app.use('*', withSlotMiddleware)

  // Brand icon — the shared assets package's file, read once at boot so
  // favicon requests never touch disk.
  const iconBuf = await readFile(faviconPath).catch(() => null)
  if (iconBuf) {
    const iconBytes = new Uint8Array(iconBuf)
    const iconHeaders = { 'Content-Type': 'image/x-icon', 'Cache-Control': 'public, max-age=86400' }
    app.get('/favicon.ico', c => c.body(iconBytes, 200, iconHeaders))
  }
  app.get('/openapi.json', c => c.json(openapiSpec))
  app.get(
    '/docs',
    Scalar({ spec: { url: '/openapi.json' }, theme: 'purple', pageTitle: 'Lucky API Docs', favicon: '/favicon.ico' }),
  )
  app.route('/', coreRouter)
  app.route('/', chatRouter)
  app.route('/', sessionRouter)
  app.route('/', capabilityRouter)
  app.route('/', orgRouter)
  app.route('/', openaiRouter)
  // Gateway inbound endpoints (webhook routes + feishu callback) moved into
  // the org router — they delegate to the @lucky/dsh-gateway plugin service.

  /** Bind one listener over this app. The bind is asynchronous and its failure
   *  arrives as an `error` event, so this waits for the socket to actually be
   *  listening — announcing first is what turned a taken port into one browser
   *  tab per supervisor respawn. */
  const listen = async (on: number, serve: Hono): Promise<HttpServer | undefined> => {
    const server = honoServe({ fetch: serve.fetch, port: on }) as HttpServer | undefined
    server?.on('error', (e) => {
      const err = e as NodeJS.ErrnoException
      if (err.code === 'EADDRINUSE') {
        console.error(`
✗ port ${on} already in use.`)
        console.error('  another lucky serve is running, or a previous')
        console.error("  instance didn't release the port. find it with:")
        console.error(`    netstat -ano | grep :${on}`)
        console.error('  then: taskkill /F /PID <pid>')
        process.exit(1)
      }
      throw e
    })
    await new Promise<void>((resolve) => {
      if (!(server instanceof HttpServer) || server.listening) {
        resolve()
        return
      }
      server.once('listening', () => {
        resolve()
      })
    })
    if (server instanceof HttpServer) attachEventsWebSocket(server)
    return server
  }

  // The backend's port serves the backend: the API, its docs, the dsh host.
  const served = await listen(port, app)

  // The web head also serves the application on its own port — the same API
  // plus the document, so the app and `/api` share an origin there. That is the
  // address a browser opens and the one the desktop's windows load; the
  // backend's port stays the backend's, with no document on it.
  if (options.web) {
    const web = new Hono()
    web.route('/', app)
    web.route('/', webRouter)
    await listen(WEB_PORT, web)
  }

  // Hermes parity (web_server.py ready surface): after the socket binds,
  // print one machine-parseable sentinel — for the lucky-live2d desktop
  // spawn to discover the port — plus one human URL line. No boot
  // animation, no "ready in Xs" card, no endpoint panel; background phases
  // (MCP/skills/memory) keep settling after this, exactly like Hermes.
  process.stdout.write(`[Lucky:prot] ${port}\n`)
  process.stdout.write(`[Lucky:listening] http://localhost:${port}\n`)

  // The web head announces the canonical URL and hands it to the default
  // browser. `serve` deliberately does not: it is the head a supervisor (the
  // desktop shell) spawns, and a browser tab per spawn is not what it asked for.
  if (options.web) {
    const url = `http://127.0.0.1:${WEB_PORT}`
    process.stdout.write(`[Lucky:web] ${url}\n`)
    if (!options.noOpen) openDefaultBrowser(url)
  }

  void prewarmHotCaches(sessions.map(s => s.id))

  await new Promise<void>((resolve) => {
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      // Node registers a default SIGINT/SIGTERM handler that calls
      // process.exit(130). Strip it BEFORE installing ours so the exit
      // code stays 0 (set explicitly below) instead of being raced by
      // Node's internal listener.
      process.removeAllListeners('SIGINT')
      process.removeAllListeners('SIGTERM')
      process.exitCode = 0
      logger('serve').info({ signal }, 'shutting down')
      const drain = new Promise<void>(resolve => setTimeout(resolve, 500))
      await Promise.race([drain, served?.close() ?? drain])
      await cleanupMcpClients()
      // Stop dsh host and dispose cordis fiber
      try {
        const { stopDshHost } = await import('@lucky/dsh-core/host.js')
        await stopDshHost()
      } catch (e) {
        logger('serve').warn({ err: errorMessage(e) }, 'stopDshHost failed')
      }
      resolve()
    }
    process.on('SIGINT', () => {
      void shutdown('SIGINT')
    })
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM')
    })
  })
  process.exit(0)
}

export {
  createSession,
  getSession,
  listSessions,
  setActiveSession,
  getActiveSession,
} from '@lucky/session/sessions.js'

async function prewarmHotCaches(sessionIds: string[]): Promise<void> {
  try {
    const [{ computeSessionStats, loadFullMessages }, { listPersonas }, { list: listSkills }] = await Promise.all([
      import('@lucky/session/sessions.js'),
      import('@lucky/persona'),
      import('@lucky/skill'),
    ])
    await Promise.all([Promise.resolve(listPersonas()), listSkills().catch(() => [])])
    for (const id of sessionIds) {
      await new Promise<void>(resolve => setImmediate(resolve))
      await Promise.all([computeSessionStats(id).catch(() => null), loadFullMessages(id).catch(() => [])])
    }
  } catch (e) {
    logger('serve').warn({ err: errorMessage(e) }, 'prewarm failed')
  }
}
