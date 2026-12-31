// Connection health from the server-event WebSocket — dsh's connection shape:
// the socket's own state (connecting / connected / disconnected) is the
// heartbeat, and the accept-time `gateway.ready` frame carries the backend's
// readiness facts. No HTTP polling; a dropped connection flips the dot at once,
// and the socket's own reconnect loop brings it back.

import { useEffect } from 'react'
import { useHealth, useUI } from '@lucky/client-runtime/stores/index.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'

const DEBOUNCE_MS = 300

export function useHealthProbe(): void {
  const [, dispatchHealth] = useHealth()
  const [uiState] = useUI()
  const settingsLoaded = uiState.settings !== null
  const baseUrl = uiState.settings?.baseUrl ?? ''

  useEffect(() => {
    // Settings are still loading: keep the neutral probing state instead of
    // flashing offline (a loud red dot) before the configured baseUrl lands.
    if (!settingsLoaded) return
    const base = baseUrl.trim()
    // Empty baseUrl → immediately mark offline; no socket, no polling.
    if (!base) {
      dispatchHealth({ type: 'resolved', state: 'offline', baseUrl: '', hostReady: false })
      return
    }

    let cancelled = false
    let off: (() => void) | undefined
    // A transient reconnect must not bounce the dot back through `probing`:
    // the window's readiness edge listens to the state, and a live→probing→live
    // cycle would tear down an in-flight persona load. Only the first attempt
    // shows probing; later reconnects keep the last resolved state until the
    // socket answers or actually drops.
    let resolvedOnce = false
    dispatchHealth({ type: 'probing', baseUrl: base })

    // Debounce the first connect so mid-typing baseUrl edits don't churn sockets.
    const timer = window.setTimeout(() => {
      if (cancelled) return
      off = connectEvents(
        (event, payload) => {
          if (cancelled || event !== 'gateway.ready') return
          // A backend that predates the facts frame answers with the accept
          // handshake only; its accept already means the port and API answer,
          // so it reads live/ready instead of pinning the dot at degraded.
          const facts = (payload ?? {}) as { agent?: unknown; host?: unknown }
          resolvedOnce = true
          dispatchHealth({
            type: 'resolved',
            state: facts.agent === 'not_initialized' ? 'degraded' : 'live',
            baseUrl: base,
            hostReady: facts.host !== 'pending' && facts.host !== 'failed',
          })
        },
        // The socket reconnects on its own; a dropped carrier is the state
        // change below, not a separate error surface.
        () => undefined,
        undefined,
        {
          sessionFilter: false,
          onState: (state) => {
            if (cancelled) return
            if (state === 'disconnected') {
              resolvedOnce = false
              dispatchHealth({ type: 'resolved', state: 'offline', baseUrl: base, hostReady: false })
            } else if (state === 'connecting' && !resolvedOnce) {
              dispatchHealth({ type: 'probing', baseUrl: base })
            }
          },
        },
      )
    }, DEBOUNCE_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      off?.()
    }
  }, [baseUrl, settingsLoaded])
}
