/** Lucky plugins: the browser extensions of lucky's own windows — a package
 *  under `~/.lucky/plugins/` declaring `lucky.client` = web. This is a
 *  different kind from the workspace `plugins/` dsh plugin packages, which
 *  compose the dsh tree and are never discovered here. The manifest answers at
 *  `/api/v1/client-plugins`, each bundle at `/client-plugins/:id/client.js`. */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Hono } from 'hono'
import type { ClientPluginManifestRow, ClientPluginWindowSpec } from '@lucky/contracts/client-plugins.js'
import { getLuckyDir } from '@lucky/home-paths'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('client-plugins')

interface DiscoveredRow extends ClientPluginManifestRow {
  file: string
}

interface PackageJson {
  name?: unknown
  exports?: Record<string, unknown>
  lucky?: { client?: { platform?: unknown }; windows?: unknown }
}

const CACHE_MS = 2_000
let cache: { at: number; rows: DiscoveredRow[] } | null = null

function isWindowSpec(value: unknown): value is ClientPluginWindowSpec {
  const w = value as Partial<ClientPluginWindowSpec> | null
  return (
    w !== null &&
    typeof w === 'object' &&
    typeof w.id === 'string' &&
    typeof w.title === 'string' &&
    typeof w.width === 'number' &&
    typeof w.height === 'number'
  )
}

/** The install root for LUCKY plugins — packages that extend lucky's own
 *  windows (`lucky.client`), never dsh plugin packages (those live in the
 *  workspace `plugins/` dir and compose the dsh tree). Created lazily. */
function pluginRoots(): string[] {
  return [join(getLuckyDir(), 'plugins')]
}

async function readPackage(dir: string): Promise<DiscoveredRow | null> {
  let pkg: PackageJson
  try {
    pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')) as PackageJson
  } catch {
    return null // not a package
  }
  try {
    if (typeof pkg.name !== 'string' || !pkg.name) return null
    if (pkg.lucky?.client?.platform !== 'web') return null
    const client = pkg.exports?.['./client'] as string | { default?: unknown } | undefined
    const entry = typeof client === 'string' ? client : client?.default
    if (typeof entry !== 'string') return null
    const file = resolve(dir, entry)
    const root = resolve(dir)
    if (!file.startsWith(root + sep) || !existsSync(file)) return null
    const windows = Array.isArray(pkg.lucky.windows)
      ? pkg.lucky.windows.filter(isWindowSpec)
      : []
    return {
      id: pkg.name,
      url: `/client-plugins/${encodeURIComponent(pkg.name)}/client.js`,
      ...(windows.length > 0 ? { windows } : {}),
      file,
    }
  } catch (e) {
    log.warn({ err: errorMessage(e) }, `client plugin ${dir} skipped`)
    return null
  }
}

async function scan(): Promise<DiscoveredRow[]> {
  const rows: DiscoveredRow[] = []
  for (const root of pluginRoots()) {
    let names: string[]
    try {
      await mkdir(root, { recursive: true })
      names = (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name)
    } catch (e) {
      log.warn({ err: errorMessage(e) }, `plugin root ${root} unreadable`)
      continue
    }
    for (const name of names) {
      const row = await readPackage(join(root, name))
      if (row) rows.push(row)
    }
  }
  return rows
}

async function discover(): Promise<DiscoveredRow[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows
  try {
    const rows = await scan()
    cache = { at: Date.now(), rows }
    return rows
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'plugin scan failed')
    return cache?.rows ?? []
  }
}

const app = new Hono()

app.get('/api/v1/client-plugins', async (c) => {
  const rows = await discover()
  return c.json({
    plugins: rows.map(({ id, url, windows }) => ({ id, url, ...(windows ? { windows } : {}) })),
  })
})

app.get('/client-plugins/:id/client.js', async (c) => {
  // The id is a discovered package id (Hono decodes the percent-encoded
  // scope slash), so its file was contained inside the package at scan time.
  const id = c.req.param('id')
  const row = (await discover()).find(r => r.id === id)
  if (!row) return c.notFound()
  const file = await readFile(row.file).catch(() => null)
  if (!file) return c.notFound()
  return c.body(new Uint8Array(file), 200, { 'Content-Type': 'text/javascript; charset=utf-8' })
})

export default app
