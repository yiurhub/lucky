/** Lucky plugin lifecycle over dsh's PluginManager on the active profile
 *  (`$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop`). dsh owns the
 *  profile manifest, the pnpm run, build-script approval and bundle reloads;
 *  this route only maps them onto lucky's console contract and returns the
 *  lucky plugin faces from `@lucky/plugin-manager`. */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import type {
  ChangeResult,
  PluginInstallRequestId,
  PluginManager,
  PluginSpecInspection,
} from '@deepseek-ai/dsh-plugin-manager'
import { getAgentContext, isAgentRuntimeReady, restartAgentRuntime } from '@lucky/agent-runtime'
import { listPlugins, pluginRootPath, searchPlugins, type InstalledPlugin } from '@lucky/plugin-manager'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('plugin-manager')
const app = new Hono()

/** The dsh PluginManager of the live host tree (throws while booting/down). */
async function manager(): Promise<PluginManager> {
  const ctx = (await getAgentContext()) as unknown as { pluginManager?: PluginManager }
  if (ctx.pluginManager === undefined) throw new Error('plugin manager unavailable')
  return ctx.pluginManager
}

/** The last install that stopped on pending build scripts — the approval
 *  retry replays the same spec with the approved names. */
let pendingInstall: { spec: string; builds: string[] } | null = null

function failure(error: unknown, event: string): { status: 400 | 500; message: string } {
  log.warn({ err: errorMessage(error) }, event)
  return { status: 500, message: errorMessage(error) }
}

/** A ChangeResult's failure text: dsh's diagnostic, else the package run's
 *  output, else the error code. */
function failureText(result: ChangeResult): string {
  const diagnostic = result.error?.diagnostic ?? ''
  if (diagnostic !== '') return diagnostic
  const output = result.packageResult?.output ?? ''
  if (output !== '') return output
  return result.error?.code ?? 'plugin operation failed'
}

function outputOf(result: ChangeResult | undefined): string {
  return result?.packageResult?.output ?? (result?.error?.diagnostic ?? '')
}

/** Restart the host tree when dsh could not apply the change live (no-hmr
 *  profiles apply every profile change at the next start). */
async function applyOutcome(result: ChangeResult): Promise<void> {
  if (result.application !== 'restart-required' || !isAgentRuntimeReady()) return
  try {
    await restartAgentRuntime()
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'host restart after plugin change failed')
  }
}

function inspectionOf(
  spec: string,
  insp: PluginSpecInspection,
  installed: InstalledPlugin | undefined,
): Record<string, unknown> {
  if (insp.status === 'refused') {
    return { spec, client: false, host: false, bundle: false, installed: false, problem: insp.problem, error: insp.reason }
  }
  const problem = insp.bundle === false ? 'not-a-bundle' : undefined
  return {
    spec,
    ...(insp.name === undefined ? {} : { name: insp.name }),
    ...(insp.version === undefined ? {} : { version: insp.version }),
    ...(insp.description === undefined ? {} : { description: insp.description }),
    client: installed?.file !== undefined,
    host: installed?.hostEntry !== undefined,
    bundle: insp.bundle === true || installed?.bundlePatches !== undefined,
    installed: installed !== undefined,
    ...(problem === undefined ? {} : { problem }),
  }
}

app.get('/api/v1/plugins', (c) => {
  return c.json({ plugins: listPlugins(), root: pluginRootPath() })
})

/** One spec's facts before install — the search dialog inspects a hit (or a
 *  typed path/git/tarball) before it offers the install button. */
app.get('/api/v1/plugins/inspect', async (c) => {
  const spec = c.req.query('spec') ?? ''
  try {
    const insp = await (await manager()).inspect(spec)
    const name = insp.status === 'accepted' ? insp.name : undefined
    const installed = name === undefined ? undefined : listPlugins().find(row => row.id === name)
    return c.json({ inspection: inspectionOf(spec, insp, installed) })
  } catch (error) {
    const { status, message } = failure(error, 'plugin inspect failed')
    return c.json({ error: message }, status)
  }
})

/** Select or deselect one installed bundle in the profile. */
app.post('/api/v1/plugins/select', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown; enabled?: unknown } | null
  const id = typeof body?.id === 'string' ? body.id : ''
  const enabled = body?.enabled === true
  if (id === '') return c.json({ error: 'id required' }, 400)
  try {
    const result = await (await manager()).setBundleEnabled(id, enabled)
    if (result.application === 'failed') return c.json({ error: failureText(result) }, 400)
    await applyOutcome(result)
    return c.json({ enabled: result.enabled ?? enabled })
  } catch (error) {
    const { status, message } = failure(error, 'plugin select failed')
    return c.json({ error: message }, status)
  }
})

app.get('/api/v1/plugins/builds', (c) => {
  return c.json({ builds: pendingInstall?.builds ?? [] })
})

app.post('/api/v1/plugins/allow-builds', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { names?: unknown } | null
  const names = Array.isArray(body?.names) ? body.names.filter((name): name is string => typeof name === 'string') : []
  if (pendingInstall === null) return c.json({ error: 'no pending build scripts' }, 400)
  try {
    const result = await (await manager()).installBundle(pendingInstall.spec, {
      enabled: true,
      requestId: randomUUID() as PluginInstallRequestId,
      approvedBuilds: names,
    })
    if (result.application === 'failed') {
      const next = result.pendingBuilds ?? []
      pendingInstall = next.length === 0 ? null : { spec: pendingInstall.spec, builds: next }
      return c.json({ output: failureText(result), pendingBuilds: next })
    }
    pendingInstall = null
    await applyOutcome(result)
    return c.json({ output: outputOf(result), pendingBuilds: [] })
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
  const spec = typeof body?.spec === 'string' ? body.spec : ''
  const requestId = typeof body?.requestId === 'string' && body.requestId !== '' ? body.requestId : undefined
  try {
    const result = await (await manager()).installBundle(spec, {
      enabled: true,
      ...(requestId === undefined ? {} : { requestId: requestId as PluginInstallRequestId }),
    })
    if (result.application === 'failed') {
      const pendingBuilds = result.pendingBuilds ?? []
      if (pendingBuilds.length > 0) {
        pendingInstall = { spec, builds: pendingBuilds }
        return c.json({ output: outputOf(result), plugin: null, pendingBuilds })
      }
      pendingInstall = null
      return c.json({ error: failureText(result) }, 400)
    }
    pendingInstall = null
    await applyOutcome(result)
    const plugin = listPlugins().find(row => row.id === result.bundle) ?? null
    return c.json({ output: outputOf(result), plugin, pendingBuilds: [] })
  } catch (error) {
    const { status, message } = failure(error, 'plugin install failed')
    return c.json({ error: message }, status)
  }
})

app.post('/api/v1/plugins/remove', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
  try {
    const result = await (await manager()).removeBundle(typeof body?.id === 'string' ? body.id : '')
    if (result.application === 'failed') return c.json({ error: failureText(result) }, 400)
    await applyOutcome(result)
    return c.json({ output: outputOf(result) })
  } catch (error) {
    const { status, message } = failure(error, 'plugin remove failed')
    return c.json({ error: message }, status)
  }
})

app.post('/api/v1/plugins/update', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
  const id = typeof body?.id === 'string' && body.id !== '' ? body.id : ''
  if (id === '') return c.json({ error: 'id required' }, 400)
  try {
    const pm = await manager()
    const listed = await pm.listVersions(id)
    if (listed.status === 'refused') return c.json({ error: `${listed.problem}: ${listed.reason}` }, 400)
    const target = listed.versions.find(version => version.bundle && version.incompatible === undefined)
    if (target === undefined) return c.json({ output: `${id} 已是最新版本 ${listed.installed}` })
    const updated = await pm.updateBundle(id, target.version, {
      ...(listed.registry === null ? {} : { registry: listed.registry }),
      requestId: randomUUID() as PluginInstallRequestId,
    })
    if (updated.result.application === 'failed') return c.json({ error: failureText(updated.result) }, 400)
    await applyOutcome(updated.result)
    return c.json({ output: outputOf(updated.result) || `${updated.from} → ${updated.to}` })
  } catch (error) {
    const { status, message } = failure(error, 'plugin update failed')
    return c.json({ error: message }, status)
  }
})

app.get('/api/v1/plugins/versions', async (c) => {
  const id = c.req.query('id') ?? ''
  if (id === '') return c.json({ error: 'id required' }, 400)
  try {
    const listed = await (await manager()).listVersions(id)
    if (listed.status === 'refused') {
      const installed = listPlugins().find(row => row.id === id)?.version ?? null
      return c.json({ error: `${listed.problem}: ${listed.reason}`, installed, versions: [], latest: installed })
    }
    const versions = listed.versions.map(version => version.version).reverse()
    return c.json({ installed: listed.installed, versions, latest: versions.at(-1) ?? null })
  } catch (error) {
    const { status, message } = failure(error, 'plugin versions failed')
    return c.json({ error: message }, status)
  }
})

export default app
