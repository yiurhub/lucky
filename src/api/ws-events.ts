/**
 * WebSocket bridge for the bus event stream. Replaces the SSE-based
 * /api/v1/chat/events route — WebSocket is bidirectional (the server
 * can push without an open HTTP request, the client doesn't need to
 * re-establish), the framing is per-message (lower overhead than SSE
 * for high-frequency event bursts), and every modern runtime ships a
 * native `WebSocket` client so the frontend doesn't need any library.
 */
import { WebSocketServer } from "ws";
import type { Server as HttpServer } from "node:http";
import { bus } from "@/services/bootstrap/events.js";
import createLogger from "@/utils/logger.js";
const log = createLogger("ws-events");

const EVENTS_PATH = "/api/v1/chat/events";

/** Attach a WebSocket server to the given HTTP server. Each client
 *  connection subscribes to bus.onAny and receives every event as a
 *  JSON text frame `{ event, data }`. On disconnect the subscription
 *  is removed — no event delivery to dead clients, no leak.
 *
 *  Per-client sessionId filter: the upgrade URL carries a `sessionId`
 *  query param (e.g. `ws://host/api/v1/chat/events?sessionId=main`).
 *  Events whose payload has a `sessionId` field are forwarded only when
 *  it matches. Events without a `sessionId` field (system-wide broadcasts
 *  like `ready`, `compaction:done`) are forwarded to every client. This
 *  stops a cron task result (sessionId = cron's job id) from being
 *  rendered as an "agent reply" in the main session's chat. */
export function attachEventsWebSocket(http: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  http.on("upgrade", (req, socket, head) => {
    // Only handle our events path; let other WS upgrades (HMR etc.)
    // fall through to their own handlers. Strip the query string so the
    // path match is exact; sessionId lives in the query.
    const url = new URL(req.url ?? "", "http://localhost");
    if (url.pathname !== EVENTS_PATH) return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, url.searchParams.get("sessionId"));
    });
  });

  wss.on("connection", (ws: import("ws").WebSocket, _req: import("http").IncomingMessage, clientSessionId: string | null) => {
    log.info({ clientSessionId }, `events ws: client connected (total=${wss.clients.size})`);

    const onAny = (event: string, payload: unknown): void => {
      if (ws.readyState !== ws.OPEN) return;
      // Per-client filter: drop events that are scoped to a different
      // session. Events without a sessionId field (system-wide broadcasts)
      // pass through to everyone. A `parentSessionId` field also routes to
      // that session's clients — background AGENT_DONE results are delivered
      // to the parent session that spawned them, not the agent's scratch
      // session (which no client is bound to).
      const p = (payload ?? {}) as { sessionId?: string; parentSessionId?: string } | null;
      const payloadSid = p?.sessionId;
      const payloadParent = p?.parentSessionId;
      if (clientSessionId && payloadSid && payloadSid !== clientSessionId && payloadParent !== clientSessionId) return;
      try {
        ws.send(JSON.stringify({ event, data: payload ?? null }));
      } catch (e: any) {
        // Serialisation failure (cyclic ref etc.) — skip this event
        // but keep the connection alive.
        log.warn(`events ws: send failed for ${event}: ${e.message}`);
      }
    };
    bus.onAny(onAny);

    // Send a "ready" frame so the client knows the stream is open
    // before any real event arrives.
    try { ws.send(JSON.stringify({ event: "ready", data: { sessionId: clientSessionId } })); }
    catch { /* handshake-time failure — client will retry on its own */ }

    ws.on("close", () => {
      bus.offAny(onAny);
      log.info({ clientSessionId }, `events ws: client disconnected (total=${wss.clients.size})`);
    });
    ws.on("error", (err: Error) => {
      log.warn(`events ws: socket error: ${err.message}`);
    });
  });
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