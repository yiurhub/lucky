import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * WebSocket bridge for the bus event stream — Hermes `tui_gateway/ws.py` +
 * `event_publisher.py` protocol parity. Framing is the gateway's
 * `{ method: "event", payload: { type, ...fields } }` envelope: a
 * `gateway.ready` event is emitted immediately on connection accept (carrying
 * `change_events: true` so the client can demote its poll loops), then every
 * bus event is forwarded with a dotted `type` (`cron.result`, `agent.done`…).
 */
import type { Server as HttpServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { healthFacts, onBootState } from '@lucky/bootstrap'
import { bus } from '@lucky/events'
import { isWebAuthenticated } from './middleware/web-auth.js'
import createLogger from '@lucky/util-core/logger.js'
const log = createLogger('ws-events')

const EVENTS_PATH = '/ws'

/** Wrap a bus event name as the gateway's dotted `type` (`cron:result` →
 *  `cron.result`). Hermes tui_gateway uses `.`-separated event types. */
function dottedType(event: string): string {
  return event.replace(/:/g, '.')
}

interface EventsClient {
  ws: import('ws').WebSocket
  sessionId: string | null
}

/** Attach a WebSocket server to the given HTTP server. One bus subscription
 *  serves every client on this server: each event is filtered per client and
 *  serialized once, then fanned out. On disconnect the client is removed — no
 *  event delivery to dead clients, no leak.
 *
 *  Per-client sessionId filter: the upgrade URL carries a `sessionId` query
 *  param. Events whose payload has a `sessionId` (or `parentSessionId`)
 *  field are forwarded only when it matches the client's. System-wide
 *  broadcasts (no sessionId) reach everyone. */
export function attachEventsWebSocket(http: HttpServer, options: { requireAuth?: boolean } = {}): void {
  const wss = new WebSocketServer({ noServer: true })
  const clients = new Set<EventsClient>()
  let unsubscribe: (() => void) | undefined

  const onAny = (event: string, payload: unknown): void => {
    if (clients.size === 0) return
    const p = (payload ?? {}) as { sessionId?: string; parentSessionId?: string } | null
    const payloadSid = p?.sessionId
    const payloadParent = p?.parentSessionId
    // A move is addressed to every window, not to the session being moved
    // to: the client's own id is stale by definition here, so filtering it
    // by the new one would drop exactly the event that corrects it.
    const broadcast = event === 'session:active-changed'
    let frame: string | undefined
    for (const client of clients) {
      const ws = client.ws
      if (ws.readyState !== ws.OPEN) continue
      if (!broadcast && client.sessionId && payloadSid && payloadSid !== client.sessionId && payloadParent !== client.sessionId) {
        continue
      }
      if (frame === undefined) {
        // Hermes gateway envelope: { method:"event", payload:{ type, ...fields } }.
        frame = JSON.stringify({ method: 'event', payload: { type: dottedType(event), ...(p ?? {}) } })
      }
      try {
        ws.send(frame)
      } catch (e) {
        log.warn(`events ws: send failed for ${event}: ${errorMessage(e)}`)
      }
    }
  }

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', 'http://localhost')
    if (url.pathname !== EVENTS_PATH) return
    if (options.requireAuth === true && !isWebAuthenticated(req.headers)) {
      socket.end(
        'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n',
      )
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, url.searchParams.get('sessionId'))
    })
  })

  wss.on(
    'connection',
    (ws: import('ws').WebSocket, _req: import('http').IncomingMessage, clientSessionId: string | null) => {
      log.info({ clientSessionId }, `events ws: client connected (total=${wss.clients.size})`)
      const client: EventsClient = { ws, sessionId: clientSessionId }
      clients.add(client)
      unsubscribe ??= bus.onAny(onAny)

      // Hermes `tui_gateway/entry.py` parity: emit `gateway.ready` immediately
      // after accept so the client knows the stream is live. `change_events`
      // signals the client may demote its polling — the WS push is authoritative.
      // The frame carries the backend's readiness facts too, and a boot-state
      // change re-sends it: the connection's handshake is the heartbeat, so no
      // client polls /health.
      let lastFacts = ''
      const sendReady = (): void => {
        if (ws.readyState !== ws.OPEN) return
        const facts = healthFacts()
        const key = `${facts.agent}:${facts.host}`
        if (key === lastFacts) return
        lastFacts = key
        try {
          ws.send(
            JSON.stringify({
              method: 'event',
              payload: { type: 'gateway.ready', change_events: true, sessionId: clientSessionId, ...facts },
            }),
          )
        } catch {
          /* handshake-time failure — client will retry on its own */
        }
      }
      sendReady()
      // Catches the dsh-phase settle after this socket opened; a boot state
      // that did not move the facts is deduped above.
      const offBoot = onBootState(sendReady)

      ws.on('close', () => {
        clients.delete(client)
        if (clients.size === 0) {
          unsubscribe?.()
          unsubscribe = undefined
        }
        offBoot()
        log.info({ clientSessionId }, `events ws: client disconnected (total=${wss.clients.size})`)
      })
      ws.on('error', (err: Error) => {
        log.warn(`events ws: socket error: ${err.message}`)
      })
    },
  )
}
