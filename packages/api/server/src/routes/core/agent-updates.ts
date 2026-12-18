/** Agent-layer update provider routes: the configured agent adapter's own
 *  identity, release check, staging and activation. */
import { Hono } from 'hono'
import { getAgentUpdateProvider } from '@lucky/agent-runtime'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('agent-update')
const app = new Hono()

app.get('/api/v1/agent-update', (c) => {
  const provider = getAgentUpdateProvider()
  if (provider === undefined) return c.json({ available: false })
  const info = provider.info()
  return c.json({ available: true, id: info.id, version: info.version })
})

app.post('/api/v1/agent-update/check', async (c) => {
  const provider = getAgentUpdateProvider()
  if (provider === undefined) return c.json({ error: 'agent update provider unavailable' }, 503)
  const body = (await c.req.json().catch(() => null)) as { channel?: unknown } | null
  const channel = typeof body?.channel === 'string' && body.channel !== '' ? body.channel : undefined
  try {
    return c.json(await provider.check({ ...(channel === undefined ? {} : { channel }), signal: c.req.raw.signal }))
  } catch (error) {
    log.warn({ err: errorMessage(error) }, 'agent update check failed')
    return c.json({ error: errorMessage(error) }, 500)
  }
})

app.post('/api/v1/agent-update/prepare', async (c) => {
  const provider = getAgentUpdateProvider()
  if (provider === undefined) return c.json({ error: 'agent update provider unavailable' }, 503)
  const body = (await c.req.json().catch(() => null)) as { version?: unknown } | null
  const version = typeof body?.version === 'string' ? body.version : ''
  if (version === '') return c.json({ error: 'version required' }, 400)
  try {
    return c.json(await provider.prepare(version, { signal: c.req.raw.signal }))
  } catch (error) {
    log.warn({ err: errorMessage(error), version }, 'agent update prepare failed')
    return c.json({ error: errorMessage(error) }, 500)
  }
})

app.post('/api/v1/agent-update/apply', async (c) => {
  const provider = getAgentUpdateProvider()
  if (provider === undefined) return c.json({ error: 'agent update provider unavailable' }, 503)
  const body = (await c.req.json().catch(() => null)) as { version?: unknown } | null
  const version = typeof body?.version === 'string' ? body.version : ''
  if (version === '') return c.json({ error: 'version required' }, 400)
  try {
    return c.json(await provider.apply(version))
  } catch (error) {
    log.warn({ err: errorMessage(error), version }, 'agent update apply failed')
    return c.json({ error: errorMessage(error) }, 500)
  }
})

export default app
