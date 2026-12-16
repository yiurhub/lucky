/** Reference-completion proxies — thin GET faces over the in-process dsh
 *  ctx feeding the live2d input trigger ('@' file/session, '/' commands).
 *  Candidates pass through verbatim (session candidates carry their canonical
 *  mention). The session rides the query, and opening it follows dsh's own
 *  reference remotes: a persisted session is resumed rather than failed. No
 *  turn starts — a keystroke only establishes the agent. Mounted at /api/v1. */

import { Hono } from 'hono'
import type { AgentContext } from '@lucky/agent-contract'
import { DEFAULT_SESSION } from '@lucky/agent/index.js'
import { getAgentContext, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('references-route')

const app = new Hono()

/** Session ids already reported as agent-less — the trigger fires at keystroke
 *  rate, so one warn per session keeps the state visible without flooding. The
 *  host-down path returns before this, so the warn covers it too. */
const warnedAgentless = new Set<string>()

/** The agent a completion request addresses: the live one, else the session's
 *  persisted log opened the way dsh opens it for the same keystroke. A session
 *  with no persisted log settles empty. */
async function requestAgent(sid: string | undefined): Promise<{ ctx: AgentContext; agent: unknown } | null> {
  if (!isAgentRuntimeReady()) return null
  const id = sid || DEFAULT_SESSION
  try {
    const ctx = await getAgentContext()
    const agent = await (await getAgentTurns()).ensure(id)
    if (agent) {
      warnedAgentless.delete(id)
      return { ctx, agent }
    }
  } catch (e) {
    log.warn({ sid: id, err: errorMessage(e) }, 'reference proxy: agent unavailable — empty candidates')
    return null
  }
  if (!warnedAgentless.has(id)) {
    warnedAgentless.add(id)
    log.warn({ sid: id }, 'reference proxy: session has no agent — empty candidates')
  }
  return null
}

// GET /api/v1/file-references?sessionId=&query= — '@' file/dir candidates.
app.get('/file-references', async (c) => {
  const hit = await requestAgent(c.req.query('sessionId'))
  if (!hit) return c.json([])
  try {
    const refs = hit.ctx.fileReferences
    if (!refs) return c.json([])
    return c.json(await refs.list(hit.agent, c.req.query('query') ?? '', c.req.raw.signal))
  } catch (e: unknown) {
    if ((e as Error | null)?.name !== 'AbortError') log.warn({ err: errorMessage(e) }, 'file-references failed')
    return c.json([])
  }
})

// GET /api/v1/session-references?sessionId=&query= — mention-carrying candidates.
app.get('/session-references', async (c) => {
  const hit = await requestAgent(c.req.query('sessionId'))
  if (!hit) return c.json([])
  try {
    const resolver = hit.ctx.sessionReferenceResolver
    if (!resolver) return c.json([])
    return c.json(
      await resolver.remoteExportCandidates(
        hit.agent,
        c.req.query('query') ?? '',
        c.req.raw.signal,
      ),
    )
  } catch (e: unknown) {
    if ((e as Error | null)?.name !== 'AbortError') log.warn({ err: errorMessage(e) }, 'session-references failed')
    return c.json([])
  }
})

// GET /api/v1/commands?sessionId= — advertised slash commands (name + description).
app.get('/commands', async (c) => {
  const hit = await requestAgent(c.req.query('sessionId'))
  if (!hit) return c.json([])
  try {
    return c.json(hit.ctx.commands.list(hit.agent))
  } catch (e: unknown) {
    log.warn({ err: errorMessage(e) }, 'commands list failed')
    return c.json([])
  }
})

export default app
