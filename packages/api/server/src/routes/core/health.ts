import { Hono } from 'hono'
import { agentReady, isAgentInitialized } from '@lucky/agent/index.js'
import { getBootState } from '@lucky/bootstrap'

const app = new Hono()

/** Whether the host the session reads need has settled, and how.
 *
 *  `live` (this route answering at all) is NOT enough to read a session: the
 *  HTTP listener binds before the boot phases run, so `dsh` is still booting
 *  while every session route is already reachable. A read in that window finds
 *  no log and reports the session missing — `/bind` answered 404 for a session
 *  that exists. A client that reads sessions gates on THIS, not on `status`. */
function hostPhase(): 'pending' | 'ready' | 'failed' {
  // Read off the record rather than destructured: the type says the phase is
  // registered, but this route answers before `setup()` has run too.
  const phase = (getBootState().phases as Record<string, { status?: string } | undefined>).dsh?.status
  if (phase === 'ready' || phase === 'failed') return phase
  return 'pending'
}

app.get('/', (c) => {
  // Warm the agent on first probe (single-flight — free after the first call)
  // so /health reaches `ready` shortly after `serve` binds, instead of sitting
  // at `not_initialized` until the first chat. Fire-and-forget: this request
  // reports the current state; the next poll sees `ready`.
  void agentReady()
  return c.json({
    status: 'ok',
    agent: isAgentInitialized() ? 'ready' : 'not_initialized',
    host: hostPhase(),
  })
})

export default app
