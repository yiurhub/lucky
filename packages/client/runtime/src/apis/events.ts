import { getBackendUrl, getSessionId } from './base'

/** The server-event socket's URL, resolved off the backend's own address.
 *
 *  Derive it — never spell the host out. A hardcoded `ws://127.0.0.1:14521`
 *  is wrong the moment the backend is pointed elsewhere (the desktop's
 *  `baseUrl` is exactly that switch), and wrong on this origin the moment
 *  the port moves: the socket then silently connects to nothing. */
export async function eventsSocketUrl(opts?: { sessionFilter?: boolean; sessionId?: string }): Promise<string> {
  const wsBase = (await getBackendUrl()).replace(/^http/, 'ws')
  const sid = opts?.sessionId ?? (opts?.sessionFilter === false ? '' : await getSessionId().catch(() => ''))
  return sid
    ? `${wsBase}/api/v1/chat/events?sessionId=${encodeURIComponent(sid)}`
    : `${wsBase}/api/v1/chat/events`
}

/** The connection generation's own state — dsh's connection vocabulary. The
 *  socket's state is the liveness signal; no HTTP heartbeat is needed. */
export type ConnectionState = 'connecting' | 'connected' | 'disconnected'

/** Open the server-event WebSocket stream. Reconnects with back-off on
 *  close / error. No polling, no fetch overhead — single persistent
 *  socket. */
export function connectEvents(
  onEvent: (event: string, payload: unknown) => void,
  onError: (e: Error) => void,
  signal?: AbortSignal,
  opts?: { sessionFilter?: boolean; sessionId?: string; onState?: (state: ConnectionState) => void },
): () => void {
  let closed = false
  let socket: WebSocket | null = null
  let reconnectTimer: number | null = null
  let onAbort: (() => void) | null = null

  const close = (): void => {
    closed = true
    if (onAbort !== null) signal?.removeEventListener('abort', onAbort)
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        socket.close()
      } catch {
        /* ignore */
      }
      socket = null
    }
  }
  onAbort = (): void => { close() }
  if (signal?.aborted) closed = true
  else signal?.addEventListener('abort', onAbort, { once: true })
  /** Opaque read — close() / the abort listener flip these outside connect(). */
  const stopped = (): boolean => closed || signal?.aborted === true

  const connect = async (): Promise<void> => {
    if (stopped()) return
    opts?.onState?.('connecting')
    // Tagged with sessionId so the backend's per-client filter can drop events
    // scoped to other sessions (a cron/task result must not land here as an
    // "agent reply"); without it the server logs clientSessionId: null and
    // forwards everything. `sessionFilter: false` opts out — the agents panel
    // spans many agent sessions and filters client-side instead.
    const url = await eventsSocketUrl(opts)
    // Closed/aborted while the URL resolved (a session read can be a round
    // trip): opening now would leak a socket no disposer can reach.
    if (stopped()) return
    const ws = new WebSocket(url)
    socket = ws
    ws.onopen = (): void => {
      opts?.onState?.('connected')
    }
    ws.onmessage = (ev: MessageEvent): void => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          method?: string
          event?: string
          data?: unknown
          payload?: { type?: string } & Record<string, unknown>
        }
        // Hermes tui_gateway envelope: { method:"event", payload:{ type, ...fields } }.
        // `gateway.ready` is the accept handshake (payload.change_events lets us
        // demote polling — the WS push is authoritative).
        if (msg.method === 'event' && msg.payload && typeof msg.payload.type === 'string') {
          const { type, ...fields } = msg.payload
          onEvent(type, fields)
          return
        }
        // Legacy { event, data } envelope (older server).
        if (msg.event) onEvent(msg.event, msg.data ?? null)
      } catch {
        /* malformed frame — skip */
      }
    }
    ws.onerror = (): void => {
      onError(new Error('events ws: socket error'))
    }
    ws.onclose = (): void => {
      socket = null
      opts?.onState?.('disconnected')
      if (closed || signal?.aborted) return
      reconnectTimer = window.setTimeout(() => {
        void connect()
      }, 1000)
    }
  }

  void connect()
  return close
}
