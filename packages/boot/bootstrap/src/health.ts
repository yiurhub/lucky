/** The backend readiness facts shared by the `/health` route and the events
 *  socket's `gateway.ready` handshake, so a client heartbeat and a one-shot
 *  probe can never disagree. */
import { isAgentInitialized } from '@lucky/agent/index.js'
import { getBootState } from './state.js'

export type HostPhase = 'pending' | 'ready' | 'failed'

/** Whether the host the session reads need has settled. The HTTP listener
 *  binds before the boot phases run, so `live` alone is not enough: a session
 *  route reached in that window reports a session that exists as missing. */
function hostPhase(): HostPhase {
  const phase = (getBootState().phases as Record<string, { status?: string } | undefined>).agent?.status
  if (phase === 'ready' || phase === 'failed') return phase
  return 'pending'
}

export interface HealthFacts {
  status: 'ok'
  agent: 'ready' | 'not_initialized'
  host: HostPhase
}

export function healthFacts(): HealthFacts {
  return {
    status: 'ok',
    agent: isAgentInitialized() ? 'ready' : 'not_initialized',
    host: hostPhase(),
  }
}
