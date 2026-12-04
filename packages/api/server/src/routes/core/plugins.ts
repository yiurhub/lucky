/** Lucky-agent plugin lifecycle: list, search, install, remove, update and
 *  version inventory over the `~/.lucky/profiles/default` pnpm root. */
import { Hono } from 'hono'
import { bus } from '@lucky/events'
import { reloadLuckyPlugins } from '@lucky/plugin-host'
import {
  approvePendingBuilds,
  BuildApprovalError,
  inspectPlugin,
  installPlugin,
  InvalidInstallSpecError,
  listPendingBuilds,
  listPlugins,
  listVersions,
  pluginRootPath,
  removePlugin,
  searchPlugins,
  setPluginEnabled,
  updatePlugin,
} from '@lucky/plugin-manager'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('plugin-manager')
const app = new Hono()

function failure(error: unknown, event: string): { status: 400 | 500; message: string } {
  log.warn({ err: errorMessage(error) }, event)
  return {
    status: error instanceof InvalidInstallSpecError || error instanceof BuildApprovalError ? 400 : 500,
    message: errorMessage(error),
  }
}

/** Announce the change to every window and rebuild the host plugin tree. */
async function changed(): Promise<void> {
  bus.emit('plugins:changed', {})
  try {
    const result = await reloadLuckyPlugins()
    if (result.failed.length > 0) log.warn({ failed: result.failed }, 'host plugins failed')
  } catch (error) {
    log.warn({ err: errorMessage(error) }, 'host plugin reload failed')
  }
}

app.get('/api/v1/plugins', async (c) => {
  return c.json({ plugins: await listPlugins(), root: pluginRootPath() })
})

/** One spec's facts before install — the search dialog inspects a hit (or a
 *  typed path/git/tarball) before it offers the install button. */
app.get('/api/v1/plugins/inspect', async (c) => {
  try {
    return c.json({ inspection: await inspectPlugin(c.req.query('spec') ?? '') })
  } catch (error) {
    const { status, message } = failure(error, 'plugin inspect failed')
    return c.json({ error: message }, status)
  }
})

/** Select or deselect one installed bundle, then rebuild the host tree. */
app.post('/api/v1/plugins/select', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown; enabled?: unknown } | null
  const id = typeof body?.id === 'string' ? body.id : ''
  const enabled = body?.enabled === true
  if (id === '') return c.json({ error: 'id required' }, 400)
  try {
    const selected = await setPluginEnabled(id, enabled)
    await changed()
    return c.json({ enabled: selected })
  } catch (error) {
    const { status, message } = failure(error, 'plugin select failed')
    return c.json({ error: message }, status)
  }
})

app.get('/api/v1/plugins/builds', async (c) => {
  return c.json({ builds: await listPendingBuilds() })
})

app.post('/api/v1/plugins/allow-builds', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { names?: unknown } | null
  const names = Array.isArray(body?.names) ? body.names.filter((name): name is string => typeof name === 'string') : []
  try {
    return c.json(await approvePendingBuilds(names))
  } catch (error) {
    const { status, message } = failure(error, 'build approval failed')
    return c.json({ error: message }, status)
  }
})

app.get('/api/v1/plugins/search', async (c) => {
  try {
    return c.json({ plugins: await searchPlugins(c.req.query('q') ?? '') })
  } catch (error) {
    const { status, message } = failure(error, 'plugin search failed')
    return c.json({ error: message }, status)
  }
})

app.post('/api/v1/plugins/install', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { spec?: unknown; requestId?: unknown } | null
  try {
    const requestId = typeof body?.requestId === 'string' && body.requestId !== '' ? body.requestId : undefined
    const result = await installPlugin(typeof body?.spec === 'string' ? body.spec : '', requestId)
    await changed()
    return c.json(result)
  } catch (error) {
    const { status, message } = failure(error, 'plugin install failed')
    return c.json({ error: message }, status)
  }
})

app.post('/api/v1/plugins/remove', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
  try {
    const output = await removePlugin(typeof body?.id === 'string' ? body.id : '')
    await changed()
    return c.json({ output })
  } catch (error) {
    const { status, message } = failure(error, 'plugin remove failed')
    return c.json({ error: message }, status)
  }
})

app.post('/api/v1/plugins/update', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
  try {
    const id = typeof body?.id === 'string' && body.id !== '' ? body.id : undefined
    const output = await updatePlugin(id)
    await changed()
    return c.json({ output })
  } catch (error) {
    const { status, message } = failure(error, 'plugin update failed')
    return c.json({ error: message }, status)
  }
})

app.get('/api/v1/plugins/versions', async (c) => {
  try {
    return c.json(await listVersions(c.req.query('id') ?? ''))
  } catch (error) {
    const { status, message } = failure(error, 'plugin versions failed')
    return c.json({ error: message }, status)
  }
})

export default app
