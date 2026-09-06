/**
 * WebSocket bridge for the bus event stream — Hermes `tui_gateway/ws.py` +
 * `event_publisher.py` protocol parity. Framing is the gateway's
 * `{ method: "event", payload: { type, ...fields } }` envelope: a
 * `gateway.ready` event is emitted immediately on connection accept (carrying
 * `change_events: true` so the client can demote its poll loops), then every
 * bus event is forwarded with a dotted `type` (`cron.result`, `agent.done`…).
 */
import type { Server as HttpServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { bus } from '@/services/bootstrap/events.js';
import createLogger from '@/utils/logger.js';
const log = createLogger('ws-events');

const EVENTS_PATH = '/api/v1/chat/events';

/** Wrap a bus event name as the gateway's dotted `type` (`cron:result` →
 *  `cron.result`). Hermes tui_gateway uses `.`-separated event types. */
function dottedType(event: string): string {
  return event.replace(/:/g, '.');
}

/** Attach a WebSocket server to the given HTTP server. Each client
 *  connection subscribes to bus.onAny and receives every event in the
 *  gateway envelope `{ method:"event", payload:{ type, ...fields } }`. On
 *  disconnect the subscription is removed — no event delivery to dead
 *  clients, no leak.
 *
 *  Per-client sessionId filter: the upgrade URL carries a `sessionId` query
 *  param. Events whose payload has a `sessionId` (or `parentSessionId`)
 *  field are forwarded only when it matches the client's. System-wide
 *  broadcasts (no sessionId) reach everyone. */
export function attachEventsWebSocket(http: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', 'http://localhost');
    if (url.pathname !== EVENTS_PATH) return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, url.searchParams.get('sessionId'));
    });
  });

  wss.on(
    'connection',
    (ws: import('ws').WebSocket, _req: import('http').IncomingMessage, clientSessionId: string | null) => {
      log.info({ clientSessionId }, `events ws: client connected (total=${wss.clients.size})`);

      const onAny = (event: string, payload: unknown): void => {
        if (ws.readyState !== ws.OPEN) return;
        const p = (payload ?? {}) as { sessionId?: string; parentSessionId?: string } | null;
        const payloadSid = p?.sessionId;
        const payloadParent = p?.parentSessionId;
        if (clientSessionId && payloadSid && payloadSid !== clientSessionId && payloadParent !== clientSessionId) {
          return;
        }
        try {
          // Hermes gateway envelope: { method:"event", payload:{ type, ...fields } }.
          ws.send(JSON.stringify({ method: 'event', payload: { type: dottedType(event), ...(p ?? {}) } }));
        } catch (e: any) {
          log.warn(`events ws: send failed for ${event}: ${e.message}`);
        }
      };
      bus.onAny(onAny);

      // Hermes `tui_gateway/entry.py` parity: emit `gateway.ready` immediately
      // after accept so the client knows the stream is live. `change_events`
      // signals the client may demote its polling — the WS push is authoritative.
      try {
        ws.send(
          JSON.stringify({
            method: 'event',
            payload: { type: 'gateway.ready', change_events: true, sessionId: clientSessionId },
          })
        );
      } catch {
        /* handshake-time failure — client will retry on its own */
      }

      ws.on('close', () => {
        bus.offAny(onAny);
        log.info({ clientSessionId }, `events ws: client disconnected (total=${wss.clients.size})`);
      });
      ws.on('error', (err: Error) => {
        log.warn(`events ws: socket error: ${err.message}`);
      });
    }
  );
}

/** Re-exported for completeness so callers can introspect the active
 *  connection count if needed (e.g. for /health). */
export function eventsClientCount(http: HttpServer): number {
  // The WebSocketServer instance is attached to the http server via
  // the `upgrade` listener; for now this is informational and returns
  // 0 until we expose the wss.
  void http;
  return 0;
}
