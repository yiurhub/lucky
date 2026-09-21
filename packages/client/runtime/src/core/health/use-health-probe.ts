// Probe the configured backend's /health endpoint and feed the health store.
// Called once at a window root. Re-probes on mount (honest from frame 0), on
// `apiBaseUrl` change (debounced while typing), and on a self-scheduling poll
// so the dot recovers when `lucky serve` starts AFTER the window opened — the
// old one-shot probe stayed red forever in that case. Cadence adapts: fast
// while not live (a freshly-started backend flips green within a beat), slow
// once live (drop detection only).

import { useEffect } from 'react'
import { useHealth, useUI } from '@lucky/client-runtime/stores/index.js'
import { probeHealth } from '@lucky/client-runtime/core/api-client.js'

const DEBOUNCE_MS = 300
const POLL_LIVE_MS = 20_000
const POLL_NOT_LIVE_MS = 4_000

export function useHealthProbe(): void {
  const [, dispatchHealth] = useHealth()
  const [uiState] = useUI()
  const apiBaseUrl = uiState.settings?.apiBaseUrl ?? ''

  useEffect(() => {
    const base = apiBaseUrl
    // Empty baseUrl → immediately mark offline, no fetch, no polling.
    if (!base.trim()) {
      dispatchHealth({ type: 'resolved', state: 'offline', baseUrl: '', hostReady: false })
      return
    }

    let cancelled = false
    /** Opaque read — the cleanup closure flips the flag outside this flow. */
    const isCancelled = (): boolean => cancelled
    let timer: number | undefined

    const run = async (): Promise<void> => {
      if (isCancelled()) return
      dispatchHealth({ type: 'probing', baseUrl: base })
      const res = await probeHealth(base)
      if (isCancelled()) return
      dispatchHealth({ type: 'resolved', state: res.state, baseUrl: base, hostReady: res.hostReady })
      // Chase a down/degraded backend fast; ease off once live.
      timer = window.setTimeout(() => { void run() }, res.state === 'live' ? POLL_LIVE_MS : POLL_NOT_LIVE_MS)
    }

    // Debounce the first probe so mid-typing baseUrl edits don't fire per keystroke.
    timer = window.setTimeout(() => { void run() }, DEBOUNCE_MS)

    // Network came back — re-probe at once instead of waiting out the timer.
    const onOnline = (): void => {
      if (isCancelled()) return
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => { void run() }, 0)
    }
    window.addEventListener('online', onOnline)

    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('online', onOnline)
    }
    // dispatchHealth is stable (reducer dispatch); apiBaseUrl is the only
    // meaningful dep — a change tears down this loop and starts a fresh one.
  }, [apiBaseUrl])
}
