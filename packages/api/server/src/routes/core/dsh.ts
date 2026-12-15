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

/** dsh's own model catalog — the provider-grouped list its model picker
 *  renders (`ModelController.catalog()` since dsh 0.3), so the console offers
 *  exactly dsh's screens. `null` while the host is down: an unavailable
 *  catalog must not read as an empty one. Live (provider failures included) —
 *  uncached. */
app.get('/model-catalog', async (c) => {
  if (!isAgentRuntimeReady()) return c.json({ catalog: null })
  try {
    const ctx = (await getAgentContext()) as unknown as {
      modelController?: { catalog(): Promise<unknown> }
    }
    if (ctx.modelController === undefined) return c.json({ catalog: null })
    return c.json({ catalog: await ctx.modelController.catalog() })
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
