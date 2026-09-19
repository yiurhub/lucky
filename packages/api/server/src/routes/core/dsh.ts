import { errorMessage } from '@lucky/util-core/errors.js'
import { Hono } from 'hono'
import { getDshContext, getDshHostState, isDshHostReady, restartDshHost } from '@lucky/dsh-core/host.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('dsh-route')
const app = new Hono()

/** dsh host info: ready state, listening port, version, boot generation.
 *  The desktop's main process polls this endpoint for the agents window: it
 *  loads the tokened URL once the host is ready and reloads the frame when the
 *  generation moves. */
app.get('/info', (c) => {
  const state = getDshHostState()
  return c.json(state)
})

/** dsh's own model catalog — the provider-grouped list its model picker
 *  renders (`SessionController.modelCatalog()`), so the console offers exactly
 *  dsh's screens. `null` while the host is down: an unavailable catalog must
 *  not read as an empty one. Live (provider failures included) — uncached. */
app.get('/model-catalog', async (c) => {
  if (!isDshHostReady()) return c.json({ catalog: null })
  try {
    return c.json({ catalog: await (await getDshContext()).sessionController.modelCatalog() })
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'model catalog read failed')
    return c.json({ catalog: null })
  }
})

/** Reboot the embedded dsh host without touching the lucky process. The same
 *  entry other plugins use (`ctx.get('luckyDshSupervisor')`), for surfaces
 *  that hold no dsh context. */
app.post('/restart', async (c) => {
  try {
    await restartDshHost()
    return c.json(getDshHostState())
  } catch (e) {
    log.error({ err: errorMessage(e) }, 'dsh host restart failed')
    return c.json({ error: 'restart failed', message: errorMessage(e) }, 500)
  }
})

export default app
