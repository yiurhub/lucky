import { errorMessage } from '@lucky/util-core/errors.js'
import { Hono } from 'hono'
import { getAgentContext, getAgentRuntimeInfo, isAgentRuntimeReady, restartAgentRuntime } from '@lucky/agent-runtime'
import logger from '@lucky/util-core/logger.js'

const log = logger('dsh-route')
const app = new Hono()

/** dsh host info: ready state, listening port, version, boot generation.
 *  The desktop's main process polls this endpoint for the agents window: it
 *  loads the tokened URL once the host is ready and reloads the frame when the
 *  generation moves. */
app.get('/info', (c) => {
  return c.json(getAgentRuntimeInfo())
})

/** The engine's model catalog — the provider-grouped list its picker renders,
 *  so the console offers exactly the routes the connected agent serves.
 *  `null` while the host is down: an unavailable catalog must not read as an
 *  empty one. Live (provider failures included) — uncached. */
app.get('/model-catalog', async (c) => {
  if (!isAgentRuntimeReady()) return c.json({ catalog: null })
  try {
    const svc = (await getAgentContext()).modelCatalog
    if (svc === undefined) return c.json({ catalog: null })
    return c.json({ catalog: await svc.catalog() })
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'model catalog read failed')
    return c.json({ catalog: null })
  }
})

/** Reboot the agent runtime without touching the lucky process. */
app.post('/restart', async (c) => {
  try {
    await restartAgentRuntime()
    return c.json(getAgentRuntimeInfo())
  } catch (e) {
    log.error({ err: errorMessage(e) }, 'dsh host restart failed')
    return c.json({ error: 'restart failed', message: errorMessage(e) }, 500)
  }
})

export default app
