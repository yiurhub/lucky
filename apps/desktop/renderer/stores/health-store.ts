export type HealthState = 'probing' | 'live' | 'degraded' | 'offline';

export interface HealthSnapshot {
  state: HealthState;
  /** Epoch ms of the last completed probe, or `null` until the first
   *  one resolves. */
  lastCheckedAt: number | null;
  /** Last resolved baseUrl — kept so a stale snapshot from a previous
   *  apiBaseUrl doesn't bleed into the next probe's render. */
  baseUrl: string | null;
}

export const initialHealth: HealthSnapshot = {
  state: 'offline',
  lastCheckedAt: null,
  baseUrl: null,
};

export type HealthAction =
  | { type: 'probing'; baseUrl: string }
  | { type: 'resolved'; state: Exclude<HealthState, 'probing'>; baseUrl: string }
  | { type: 'reset' };

export function healthReducer(state: HealthSnapshot, action: HealthAction): HealthSnapshot {
  switch (action.type) {
    case 'probing':
      return { state: 'probing', lastCheckedAt: state.lastCheckedAt, baseUrl: action.baseUrl };
    case 'resolved':
      return { state: action.state, lastCheckedAt: Date.now(), baseUrl: action.baseUrl };
    case 'reset':
      return initialHealth;
    default:
      return state;
  }
}
