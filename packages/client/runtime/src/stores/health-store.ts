export type HealthState = 'probing' | 'live' | 'degraded' | 'offline'

export interface HealthSnapshot {
  state: HealthState
  /** Epoch ms of the last completed probe, or `null` until the first
   *  one resolves. */
  lastCheckedAt: number | null
  /** Last resolved baseUrl — kept so a stale snapshot from a previous
   *  baseUrl doesn't bleed into the next probe's render. */
  baseUrl: string | null
  /** The backend's own `host` verdict: whether the dsh host a session read
   *  needs has settled. `live` alone is not enough — the listener binds before
   *  the boot phases run, so a session route reached in that window reports the
   *  session missing. Only a session-reading surface consults this. */
  hostReady: boolean
}

export const initialHealth: HealthSnapshot = {
  // Neutral until the first probe resolves: an unprobed backend must not
  // flash the offline error color on first paint (dsh's connecting state).
  state: 'probing',
  lastCheckedAt: null,
  baseUrl: null,
  hostReady: false,
}

export type HealthAction =
  | { type: 'probing'; baseUrl: string }
  | { type: 'resolved'; state: Exclude<HealthState, 'probing'>; baseUrl: string; hostReady: boolean }
  | { type: 'reset' }

export function healthReducer(state: HealthSnapshot, action: HealthAction): HealthSnapshot {
  switch (action.type) {
    case 'probing':
      return { ...state, state: 'probing', baseUrl: action.baseUrl }
    case 'resolved':
      return {
        state: action.state,
        lastCheckedAt: Date.now(),
        baseUrl: action.baseUrl,
        hostReady: action.hostReady,
      }
    case 'reset':
      return initialHealth
    default:
      return state
  }
}
