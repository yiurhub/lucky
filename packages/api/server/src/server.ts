import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { faviconPath } from '@lucky/assets'
import { getApiPort } from '@lucky/settings/store.js'
import { WEB_PORT } from '@lucky/contracts/app-config.js'
import { initCoreServices, isCoreInitialised, getBootState, onBootState } from '@lucky/bootstrap'
import { getAgentContextSync } from '@lucky/agent-runtime'
import type { AgentRemoteUrlService } from '@lucky/agent-contract'
import logger from '@lucky/util-core/logger.js'
import { openDefaultBrowser } from '@lucky/util-core'
import { errorMessage } from '@lucky/util-core/errors.js'
import { initTTS } from '@lucky/tts'
import { authorizeWebRequest } from './middleware/web-auth.js'
import { withSlot } from './concurrency.js'
import { attachEventsWebSocket } from './ws-events.js'
import { watchWebBuild } from './web-build-watch.js'
import { installDesktopChannel, sendDesktopReady, sendShutdownComplete } from './desktop-channel.js'
import {
  dispatch,
  sendBytes,
  sendJson,
  type HttpContext,
  type HttpRoute,
} from './http.js'
import { live2dRoutes } from './routes/capability/live2d.js'
import { personaRoutes } from './routes/org/persona.js'
import { gatewayRoutes } from './routes/org/gateway.js'
import { handleRpcRequest } from './rpc/index.js'
import { prewarmUsage } from './rpc/usage.js'
import { webRoutes } from './routes/core/web.js'
import { coreRoutes } from './routes/core/static.js'

const log = logger('http')

/** Resolves with the connected agent's remote-URL/auth seam once its host tree
 *  has mounted — the boot state machine announces each phase, so no timer or
 *  polling is involved. */
function waitForRemoteUrlService(): Promise<AgentRemoteUrlService | undefined> {
  const read = (): AgentRemoteUrlService | undefined => getAgentContextSync()?.remoteUrl
  const agentDone = (phases: Record<string, { status?: string }>): boolean => {
    const phase = phases.agent as { status?: string } | undefined
    return phase !== undefined && phase.status !== 'pending' && phase.status !== 'running'
  }
  const initial = read()
  if (initial !== undefined) return Promise.resolve(initial)
  const boot = getBootState() as { status?: string; phases: Record<string, { status?: string }> }
  if (boot.status === 'failed' || agentDone(boot.phases)) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    let settled = false
    const disposeRef: { off?: () => void } = {}
    const finish = (value: AgentRemoteUrlService | undefined): void => {
      if (settled) return
      settled = true
      resolve(value)
      disposeRef.off?.()
    }
    disposeRef.off = onBootState((state) => {
      const service = read()
      if (service !== undefined) {
        finish(service)
        return
      }
      const current = state as { status?: string; phases: Record<string, { status?: string }> }
      if (current.status === 'failed' || agentDone(current.phases)) finish(undefined)
    })
  })
}

const rpcRoutes: HttpRoute[] = [
  {
    method: 'POST',
    path: '/api/:namespace/:method',
    handler: handleRpcRequest,
  },
]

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
  // Brand icon — the shared assets package's file, read once at boot so
  // favicon requests never touch disk.
  const [, iconBuf] = await Promise.all([
    initTTS(),
    readFile(faviconPath).catch(() => null),
  ])

  const port = getApiPort()

  const apiRoutes: HttpRoute[] = [
    ...(iconBuf === null
      ? []
      : [{
        method: 'GET' as const,
        path: '/favicon.ico',
        handler: (ctx: HttpContext): void => {
          sendBytes(ctx.res, 200, iconBuf, {
            'Content-Type': 'image/x-icon',
            'Cache-Control': 'public, max-age=86400',
          })
        },
      }]),
    ...rpcRoutes,
    ...live2dRoutes,
    ...personaRoutes,
    ...gatewayRoutes,
    ...coreRoutes,
  ]

  /** One request through the same pipeline the middlewares gave: CORS, slow
   *  request logging, the admission semaphore, then the route table. */
  const handleRequest = async (
    ctx: HttpContext,
    routes: readonly HttpRoute[],
    requireAuth: boolean,
    start: number,
  ): Promise<void> => {
    const { req, res } = ctx
    let timed = false
    try {
      if (requireAuth && !(await authorizeWebRequest(ctx))) return
      if (req.method === 'OPTIONS') {
        const requested = req.headers['access-control-request-headers']
        const allowHeaders = requested === undefined
          ? undefined
          : (Array.isArray(requested) ? requested.join(',') : requested)
            .split(',').map(header => header.trim()).join(',')
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,DELETE,PATCH,QUERY',
          ...(allowHeaders === undefined ? {} : {
            'Access-Control-Allow-Headers': allowHeaders,
            Vary: 'Access-Control-Request-Headers',
          }),
        })
        res.end()
        return
      }
      timed = true
      const run = (): Promise<void> => dispatch(ctx, routes)
      try {
        await withSlot(run)
      } catch (e) {
        if (errorMessage(e) === 'server busy') {
          sendJson(res, 503, { error: 'Server busy, retry shortly' })
          return
        }
        throw e
      }
    } catch (e) {
      log.error({ err: errorMessage(e), method: req.method, path: ctx.pathname }, 'request failed')
      if (!res.headersSent) sendJson(res, 500, { error: errorMessage(e) })
      else if (!res.writableEnded) res.end()
    } finally {
      if (timed) {
        const ms = performance.now() - start
        if (res.statusCode >= 400 || ms > 50) {
          log.warn({ method: req.method, path: ctx.pathname, status: res.statusCode, ms: Math.round(ms) }, 'slow/err')
        }
      }
    }
  }

  const makeListener = (requireAuth: boolean): ((req: IncomingMessage, res: ServerResponse) => void) => {
    const routes = requireAuth ? [...apiRoutes, ...webRoutes] : apiRoutes
    return (req, res) => {
      const start = performance.now()
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      res.setHeader('Access-Control-Allow-Origin', '*')
      const host = req.headers.host ?? `127.0.0.1:${port}`
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://${host}`)
      } catch {
        url = new URL(req.url ?? '/', 'http://127.0.0.1')
      }
      const ctx: HttpContext = {
        req,
        res,
        url,
        pathname: url.pathname,
        params: {},
        signal: controller.signal,
      }
      void handleRequest(ctx, routes, requireAuth, start)
    }
  }

  /** The one shutdown path. A signal reaches it on a POSIX host; on Windows a
   *  parent's `child.kill()` is an immediate TerminateProcess that no handler
   *  ever sees, so the desktop asks over the IPC channel instead
   *  (`desktop-channel.ts`) — otherwise the process dies with its embedded dsh
   *  host still bound, and the NEXT launch fails its dsh phase on EADDRINUSE
   *  and exits 1. */
  // The keep-alive the shutdown path releases, created HERE rather than after
  // the listeners bind: a signal or an IPC shutdown that lands while the
  // second listener is still coming up must still be able to end the process.
  // With the resolver assigned later, that early shutdown released nothing and
  // the process then sat on a promise nobody could resolve, ignoring every
  // later signal. `api` is bound once the first listener is up — a shutdown
  // before that simply has no listener to drain.
  const live: { api?: HttpServer; release: () => void } = { release: () => {} }
  const keepAlive = new Promise<void>((resolve) => { live.release = resolve })
  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    // One teardown per process: a signal racing the desktop's IPC shutdown
    // must not run stopDshHost (or the drain) twice.
    if (shuttingDown) return
    shuttingDown = true
    // Node registers a default SIGINT/SIGTERM handler that calls
    // process.exit(130). Strip it BEFORE installing ours so the exit code stays
    // 0 (set explicitly below) instead of being raced by Node's listener.
    process.removeAllListeners('SIGINT')
    process.removeAllListeners('SIGTERM')
    process.exitCode = 0
    logger('serve').info({ signal }, 'shutting down')
    const drain = new Promise<void>(resolve => setTimeout(resolve, 500))
    await Promise.race([drain, live.api?.close() ?? drain])
    // Stop dsh host and dispose cordis fiber. dsh's shutdown controller bounds
    // its own dispose at 5s; cap the wait here too so a wedged plugin effect
    // never keeps the shell's quit handoff waiting.
    try {
      const { stopAgentRuntime } = await import('@lucky/agent-runtime')
      const stop = stopAgentRuntime().catch((e: unknown) => {
        logger('serve').warn({ err: errorMessage(e) }, 'stopDshHost failed')
      })
      await Promise.race([
        stop,
        new Promise<void>((resolve) => { setTimeout(resolve, 2_000).unref() }),
      ])
    } catch (e) {
      logger('serve').warn({ err: errorMessage(e) }, 'stopDshHost failed')
    }
    // The shell's shutdown is answered before the process ends — its update
    // handoff holds installation until this acknowledgement arrives.
    await sendShutdownComplete()
    live.release()
  }
  // The desktop's side of the lifecycle: readiness, shutdown, the update-task
  // lock. Installed before the listeners bind so a teardown that lands while
  // they are still coming up still reaches `shutdown`.
  installDesktopChannel({
    shutdown,
    url: options.web ? `http://127.0.0.1:${WEB_PORT}` : `http://127.0.0.1:${port}`,
  })
  process.on('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM')
  })

  /** Bind one listener over the route table. The bind is asynchronous and its
   *  failure arrives as an `error` event, so this waits for the socket to
   *  actually be listening — announcing first is what turned a taken port into
   *  one browser tab per supervisor respawn. */
  const listen = async (
    on: number,
    handler: (req: IncomingMessage, res: ServerResponse) => void,
    requireAuth = false,
  ): Promise<HttpServer> => {
    const server = createServer(handler)
    server.on('error', (e) => {
      const err = e as NodeJS.ErrnoException
      if (err.code === 'EADDRINUSE') {
        console.error(`
✗ port ${on} already in use.`)
        console.error('  another lucky serve is running, or a previous')
        console.error("  instance didn't release the port. find it with:")
        console.error(`    netstat -ano | grep :${on}`)
        console.error('  then: taskkill /F /PID <pid>')
      } else {
        console.error(`✗ server failed on port ${on}: ${e instanceof Error ? e.message : String(e)}`)
      }
      process.exit(1)
    })
    await new Promise<void>((resolve) => {
      server.once('listening', () => {
        resolve()
      })
      server.listen(on)
    })
    attachEventsWebSocket(server, { requireAuth })
    return server
  }

  // The backend's port serves the backend: the API, its docs, the dsh host.
  const served = await listen(port, makeListener(false))
  live.api = served

  // The web head also serves the application on its own port — the same API
  // plus the document, so the app and `/api` share an origin there. That is the
  // address a browser opens and the one the desktop's windows load; the
  // backend's port stays the backend's, with no document on it.
  if (options.web) {
    await listen(WEB_PORT, makeListener(true), true)
  }
  // The desktop shell may open its windows now: the document and the API
  // answer. Background boot phases keep settling behind the UI.
  sendDesktopReady()

  // The served document's rebuild signal: `pnpm dev:web` rebuilds the trees,
  // this announces the change and every window reloads onto the new bundle.
  // The same seam whether or not THIS head serves the document — the desktop's
  // windows read the same tree over the app scheme and the same event socket.
  watchWebBuild()

  // Warm the usage dashboard's default windows off the request path once the
  // listeners are up; writes refresh the same windows in the background.
  const usageWarm = setTimeout(() => { prewarmUsage() }, 250)
  usageWarm.unref()

  // Hermes parity (web_server.py ready surface): after the socket binds,
  // print one machine-parseable sentinel — for the lucky-live2d desktop
  // spawn to discover the port — plus one human URL line. No boot
  // animation, no "ready in Xs" card, no endpoint panel; background phases
  // (MCP/skills/memory) keep settling after this, exactly like Hermes.
  process.stdout.write(`[Lucky:prot] ${port}\n`)
  // `127.0.0.1`, not `localhost`: the web head below announces the same form,
  // and the two are DIFFERENT origins — `localhost` resolves through the
  // hosts file and may answer on ::1, so a browser that stored its preferences
  // at one would not find them at the other. One spelling everywhere.
  process.stdout.write(`[Lucky:listening] http://127.0.0.1:${port}\n`)

  // The web head announces the canonical URL and hands it to the default
  // browser. `serve` deliberately does not: it is the head a supervisor (the
  // desktop shell) spawns, and a browser tab per spawn is not what it asked for.
  if (options.web) {
    // The web head is gated by the connected agent's browser auth: announce
    // the tokenized URL once that adapter is up, so opening it exchanges the
    // token for the session cookie on the first visit.
    void (async () => {
      const base = `http://127.0.0.1:${WEB_PORT}`
      const auth = await waitForRemoteUrlService()
      const url = auth?.authenticatedUrl(base) ?? base
      process.stdout.write(`[Lucky:web] ${url}
`)
      if (!options.noOpen) void openDefaultBrowser(url)
    })()
  }

  // Keep the process alive until `shutdown` above releases it.
  await keepAlive
  process.exit(0)
}
