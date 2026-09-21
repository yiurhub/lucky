/** /health probe timeout: short enough that a stuck backend surfaces within
 *  a beat of the user glancing at the dot, long enough to tolerate a cold
 *  start of lucky serve(). */
const HEALTH_PROBE_TIMEOUT_MS = 3_000

export type HealthState = 'live' | 'degraded' | 'offline'

export interface HealthProbeResult {
  state: HealthState
  /** HTTP status when one was reached, or 0 for transport errors. */
  httpStatus: number
  /** Whether the dsh host the SESSION reads need has settled.
   *
   *  `live` says the backend answers; it does NOT say a session can be read.
   *  The HTTP listener binds before the boot phases run, so a session route
   *  reached in that window finds no log and reports the session missing —
   *  `/bind` answers 404 for a session that exists. A client that lists or
   *  switches sessions waits for THIS. `pending` covers both "still booting"
   *  and "this backend is too old to say", which are the same instruction. */
  hostReady: boolean
}

/** One-shot health probe against the configured backend.
 *  - Empty / whitespace `baseUrl` → `{ state: 'offline' }` (no fetch).
 *  - HTTP 2xx + `agent: 'ready'` → `live`.
 *  - HTTP 2xx + agent != `ready` → `degraded` (serve() is up but the agent
 *    graph hasn't finished compiling).
 *  - Any non-2xx, timeout, abort, or transport error → `offline`.
 *  Never throws — callers can treat the return value as a verdict. */
export async function probeHealth(baseUrl: string, signal?: AbortSignal): Promise<HealthProbeResult> {
  const trimmed = baseUrl.trim()
  if (!trimmed) return { state: 'offline', httpStatus: 0, hostReady: false }
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => { ctrl.abort() }, HEALTH_PROBE_TIMEOUT_MS)
  // Chain any caller signal into our controller so a parent abort
  // also short-circuits the in-flight fetch.
  const onCallerAbort = (): void => { ctrl.abort() }
  if (signal) {
    if (signal.aborted) ctrl.abort()
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  try {
    const res = await fetch(`${trimmed}/health`, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return { state: 'offline', httpStatus: res.status, hostReady: false }
    const body = (await res.json()) as { status?: string; agent?: string; host?: string }
    const hostReady = body.host === 'ready'
    if (body.agent === 'ready') return { state: 'live', httpStatus: res.status, hostReady }
    return { state: 'degraded', httpStatus: res.status, hostReady }
  } catch {
    return { state: 'offline', httpStatus: 0, hostReady: false }
  } finally {
    window.clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onCallerAbort)
  }
}
