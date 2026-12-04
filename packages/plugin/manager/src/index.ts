/** Lucky-agent plugin management over the `~/.lucky/profiles/default` pnpm root.
 *
 *  A plugin is a package tagged `lucky-agent` that exports `./client` under
 *  `lucky.client.platform = "web"`. Installed packages live in the root's
 *  `dependencies` and `node_modules`; a local directory is recorded as a
 *  `file:` dependency. Install, remove and update run pnpm in that root, so
 *  versions, the lockfile and transitive dependencies are pnpm's, the same
 *  design dsh uses for its profile plugins. */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { ClientPluginWindowSpec } from '@lucky/contracts/client-plugins.js'
import { bus } from '@lucky/events'
import { getLuckyDir } from '@lucky/home-paths'
import { errorMessage } from '@lucky/util-core/errors.js'
import {
  approveBuilds,
  listPendingBuilds as readPendingBuilds,
  recordPendingBuilds,
} from './build-approval.js'
import { parseInstallSpec, type ParsedInstallSpec } from './install-spec.js'

export { BuildApprovalError, blockedBuildNames } from './build-approval.js'
export { InvalidInstallSpecError, parseInstallSpec } from './install-spec.js'
export type { ParsedInstallSpec } from './install-spec.js'

/** The npm keyword a package must carry to be recognized as a lucky plugin. */
export const PLUGIN_TAG = 'lucky-agent'

/** One installed plugin, resolved to its package directory and its faces. */
export interface InstalledPlugin {
  /** Installed package name (the dependency key). */
  id: string
  version: string
  description?: string
  /** The recorded dependency value (`^1.2.0`, `file:./x`, a git URL, …). */
  spec: string
  dir: string
  /** Absolute path of the browser bundle, when the package has a client face. */
  file?: string
  /** Absolute path of the Node entry, when the package has a host face. */
  hostEntry?: string
  /** Absolute paths of the bundle patch files, when the package is a bundle. */
  bundlePatches?: string[]
  windows?: ClientPluginWindowSpec[]
  /** A bundle is selected in the profile's `lucky.profile.bundles`; a package
   *  without a bundle patch has nothing to select and reads as enabled. */
  enabled: boolean
}

/** The lucky profile root every install writes. */
export function pluginRootPath(): string {
  return pluginRoot()
}

/** One registry search hit. */
export interface PluginSearchRow {
  id: string
  version: string
  description?: string
  publisher?: string
}

/** One plugin's version inventory. */
export interface PluginVersions {
  installed: string | null
  versions: string[]
  latest: string | null
}

interface RootManifest {
  name?: string
  private?: boolean
  dependencies?: Record<string, string>
  lucky?: { profile?: { bundles?: string[] } }
}

interface PackageJson {
  name?: unknown
  version?: unknown
  description?: unknown
  keywords?: unknown
  main?: unknown
  exports?: Record<string, unknown>
  lucky?: {
    client?: { platform?: unknown }
    bundle?: { patch?: unknown }
    windows?: unknown
  }
}

const INSTALL_TIMEOUT_MS = 5 * 60_000
const OUTPUT_LIMIT = 64_000
const PROFILE_NAME = 'default'
const PROFILE_PATCH = 'cordis.patch.yml'
const PROFILE_PNPM = `packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false
`

/** The dsh-shaped lucky profile every plugin is installed into. */
export function pluginRoot(): string {
  return join(getLuckyDir(), 'profiles', PROFILE_NAME)
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

/** Adopt the pre-profile `~/.lucky/plugins` root once. The old and new roots
 *  never coexist: a successful move is the whole migration. pnpm's virtual
 *  store is keyed by the root's old absolute path, so it is dropped and rebuilt
 *  at the profile location. */
async function migrateLegacyRoot(root: string): Promise<boolean> {
  const legacy = join(getLuckyDir(), 'plugins')
  if (!existsSync(join(legacy, 'package.json')) || existsSync(join(root, 'package.json'))) return false
  await mkdir(join(getLuckyDir(), 'profiles'), { recursive: true })
  await rename(legacy, root)
  await rm(join(root, 'node_modules'), { recursive: true, force: true })
  return true
}

async function ensureProfileFiles(root: string): Promise<void> {
  const patch = join(root, PROFILE_PATCH)
  if (!existsSync(patch)) await writeFile(patch, '[]\n', 'utf8')
  const rootConfig = join(root, 'cordis.yml')
  if (!existsSync(rootConfig)) {
    await writeFile(rootConfig, '# lucky profile root — the tree is composed as patches\n[]\n', 'utf8')
  }
  const workspace = join(root, 'pnpm-workspace.yaml')
  if (!existsSync(workspace)) await writeFile(workspace, PROFILE_PNPM, 'utf8')
}

async function ensureRoot(): Promise<RootManifest> {
  const root = pluginRoot()
  const migrated = await migrateLegacyRoot(root)
  await mkdir(root, { recursive: true })
  const path = join(root, 'package.json')
  const manifest = await readJson<RootManifest>(path)
  if (manifest !== null) {
    let changed = false
    if (manifest.dependencies === undefined) {
      manifest.dependencies = {}
      changed = true
    }
    if (manifest.lucky === undefined) {
      manifest.lucky = { profile: { bundles: [] } }
      changed = true
    }
    if (manifest.name === undefined || manifest.name === 'lucky-plugins') {
      manifest.name = `lucky-profile-${PROFILE_NAME}`
      changed = true
    }
    if (manifest.private !== true) {
      manifest.private = true
      changed = true
    }
    if (changed) await writeRoot(manifest)
    await ensureProfileFiles(root)
    if (migrated) await runPnpmRaw(['install'])
    return manifest
  }
  const next: RootManifest = {
    name: `lucky-profile-${PROFILE_NAME}`,
    private: true,
    dependencies: {},
    lucky: { profile: { bundles: [] } },
  }
  await writeFile(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  await ensureProfileFiles(root)
  return next
}

async function writeRoot(manifest: RootManifest): Promise<void> {
  await writeFile(join(pluginRoot(), 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

async function setBundles(bundles: string[]): Promise<void> {
  const manifest = await ensureRoot()
  manifest.lucky ??= { profile: { bundles: [] } }
  manifest.lucky.profile ??= { bundles: [] }
  manifest.lucky.profile.bundles = bundles
  await writeRoot(manifest)
}

function clientEntry(pkg: PackageJson): string | null {
  if (pkg.lucky?.client?.platform !== 'web') return null
  const client = pkg.exports?.['./client']
  const entry = typeof client === 'string' ? client : (client as { default?: unknown } | undefined)?.default
  return typeof entry === 'string' ? entry : null
}

function nodeEntry(pkg: PackageJson): string | null {
  const root = pkg.exports?.['.']
  const entry = typeof root === 'string' ? root : (root as { default?: unknown } | undefined)?.default
  if (typeof entry === 'string') return entry
  return typeof pkg.main === 'string' ? pkg.main : null
}

function bundlePatches(pkg: PackageJson, dir: string): string[] {
  const declared = pkg.lucky?.bundle?.patch
  const files = typeof declared === 'string'
    ? [declared]
    : Array.isArray(declared) ? declared.filter((file): file is string => typeof file === 'string') : []
  return files
    .map(file => resolve(dir, file))
    .filter(file => file.startsWith(`${resolve(dir)}${sep}`) && existsSync(file))
}

function isWindowSpec(value: unknown): value is ClientPluginWindowSpec {
  const w = value as Partial<ClientPluginWindowSpec> | null
  return w !== null && typeof w === 'object'
    && typeof w.id === 'string' && typeof w.title === 'string'
    && typeof w.width === 'number' && typeof w.height === 'number'
}

/** A dependency pnpm recorded as a tarball, not a local package directory. */
const TARBALL_DEP = /\.(?:tgz|tar\.gz)(?:#.*)?$/i

function packageDir(root: string, name: string, spec: string): string | null {
  const local = /^(file|link):(.*)$/s.exec(spec)
  const path = local?.[2] ?? ''
  const dir = local !== null && !TARBALL_DEP.test(path)
    ? resolve(root, path.replace(/^~(?=$|[\\/])/, () => homedir()))
    : join(root, 'node_modules', ...name.split('/'))
  return existsSync(join(dir, 'package.json')) ? dir : null
}

/** Adopt local package directories already sitting under the root as `file:`
 *  dependencies, so an installation made before the manager existed keeps
 *  working under the same resolver. */
async function adoptLocalDirs(root: string, manifest: RootManifest): Promise<boolean> {
  let changed = false
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    if (Object.hasOwn(manifest.dependencies ?? {}, entry.name)) continue
    const pkg = await readJson<PackageJson>(join(root, entry.name, 'package.json'))
    if (pkg === null
      || (clientEntry(pkg) === null && nodeEntry(pkg) === null && bundlePatches(pkg, join(root, entry.name)).length === 0)) continue
    manifest.dependencies ??= {}
    manifest.dependencies[typeof pkg.name === 'string' ? pkg.name : entry.name] = `file:./${entry.name}`
    changed = true
  }
  return changed
}

/** Every installed plugin the manager recognizes, ordered by package name. */
export async function listPlugins(): Promise<InstalledPlugin[]> {
  const root = pluginRoot()
  const manifest = await ensureRoot()
  if (await adoptLocalDirs(root, manifest)) await writeRoot(manifest)
  const rows: InstalledPlugin[] = []
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    const dir = packageDir(root, name, spec)
    if (dir === null) continue
    const pkg = await readJson<PackageJson>(join(dir, 'package.json'))
    if (pkg === null) continue
    const client = clientEntry(pkg)
    const host = nodeEntry(pkg)
    const file = client === null ? null : resolve(dir, client)
    const hostEntry = host === null ? null : resolve(dir, host)
    const validFile = file !== null && file.startsWith(`${resolve(dir)}${sep}`) && existsSync(file)
    const validHost = hostEntry !== null && hostEntry.startsWith(`${resolve(dir)}${sep}`) && existsSync(hostEntry)
    const patches = bundlePatches(pkg, dir)
    if (!validFile && !validHost && patches.length === 0) continue
    const windows = Array.isArray(pkg.lucky?.windows) ? pkg.lucky.windows.filter(isWindowSpec) : []
    const bundles = new Set(manifest.lucky?.profile?.bundles ?? [])
    rows.push({
      id: name,
      version: typeof pkg.version === 'string' ? pkg.version : '0.0.0',
      ...(typeof pkg.description === 'string' && pkg.description !== '' ? { description: pkg.description } : {}),
      spec,
      dir,
      ...(validFile ? { file } : {}),
      ...(validHost ? { hostEntry } : {}),
      ...(patches.length > 0 ? { bundlePatches: patches } : {}),
      ...(windows.length > 0 ? { windows } : {}),
      enabled: patches.length === 0 || bundles.has(name),
    })
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id))
}

/** One spec's facts before install — dsh's `inspect` shape, so the dialog can
 *  show what a package is and refuse a non-plugin before pnpm writes. */
export interface PluginInspection {
  spec: string
  name?: string
  version?: string
  description?: string
  /** The faces the package declares (`lucky.client`, a Node entry, a bundle patch). */
  client: boolean
  host: boolean
  bundle: boolean
  installed: boolean
  problem?: 'invalid-spec' | 'already-installed' | 'not-found' | 'not-a-plugin' | 'network' | 'unknown'
  error?: string
}

function faceFacts(pkg: PackageJson): { client: boolean; host: boolean; bundle: boolean } {
  return {
    client: clientEntry(pkg) !== null,
    host: nodeEntry(pkg) !== null,
    bundle: pkg.lucky?.bundle?.patch !== undefined,
  }
}

/** Inspect one install spec without installing it. A registry name is read
 *  through `pnpm view` in the profile, so the same proxy/auth apply as the
 *  install; a local path reads its own manifest; git/tarball resolve only
 *  their form before the fetch. */
export async function inspectPlugin(raw: string): Promise<PluginInspection> {
  const base: PluginInspection = { spec: raw.trim(), client: false, host: false, bundle: false, installed: false }
  let parsed: ParsedInstallSpec
  try {
    parsed = parseInstallSpec(raw)
  } catch (e) {
    return { ...base, problem: 'invalid-spec', error: errorMessage(e) }
  }
  const manifest = await ensureRoot().catch(() => null)
  const deps = manifest?.dependencies ?? {}
  if (parsed.kind === 'path') {
    const pkg = await readJson<PackageJson>(join(parsed.path, 'package.json'))
    if (pkg === null) return { ...base, problem: 'not-found', error: `no package.json at ${parsed.path}` }
    const facts = faceFacts(pkg)
    const name = typeof pkg.name === 'string' ? pkg.name : undefined
    return {
      spec: parsed.spec,
      ...(name === undefined ? {} : { name }),
      ...(typeof pkg.version === 'string' ? { version: pkg.version } : {}),
      ...(typeof pkg.description === 'string' && pkg.description !== '' ? { description: pkg.description } : {}),
      ...facts,
      installed: name !== undefined && Object.hasOwn(deps, name),
      ...(facts.client || facts.host || facts.bundle ? {} : { problem: 'not-a-plugin' }),
    }
  }
  if (parsed.kind === 'registry') {
    if (Object.hasOwn(deps, parsed.name)) {
      return { ...base, name: parsed.name, installed: true, problem: 'already-installed' }
    }
    try {
      const out = await runPnpmRaw(['view', parsed.name, '--json'])
      const start = out.search(/[{[]/u)
      const pkg = start === -1 ? null : (JSON.parse(out.slice(start)) as PackageJson)
      if (pkg === null) return { ...base, name: parsed.name, problem: 'not-found' }
      const facts = faceFacts(pkg)
      return {
        spec: parsed.spec,
        name: parsed.name,
        ...(typeof pkg.version === 'string' ? { version: pkg.version } : {}),
        ...(typeof pkg.description === 'string' && pkg.description !== '' ? { description: pkg.description } : {}),
        ...facts,
        installed: false,
        ...(facts.client || facts.host || facts.bundle ? {} : { problem: 'not-a-plugin' }),
      }
    } catch (e) {
      const message = errorMessage(e)
      const notFound = /E404|not found|ERR_PNPM_FETCH_404|404 Not Found/i.test(message)
      return { ...base, name: parsed.name, problem: notFound ? 'not-found' : 'network', error: message }
    }
  }
  // git/tarball: only the form is known before the fetch; the post-install
  // check remains the authority on whether it is a plugin.
  return { ...base, ...(parsed.kind === 'tarball' && parsed.host !== undefined ? { error: parsed.host } : {}) }
}

/** Select or deselect one installed bundle in `lucky.profile.bundles` without
 *  touching its package — dsh's bundle selection, in lucky's own profile. A
 *  package without a bundle patch has nothing to select. */
export async function setPluginEnabled(id: string, enabled: boolean): Promise<boolean> {
  const manifest = await ensureRoot()
  const plugin = (await listPlugins()).find(row => row.id === id)
  if (plugin === undefined) throw new Error(`not installed: ${id}`)
  if (plugin.bundlePatches === undefined || plugin.bundlePatches.length === 0) return plugin.enabled
  const bundles = new Set(manifest.lucky?.profile?.bundles ?? [])
  if (enabled) bundles.add(id)
  else bundles.delete(id)
  await setBundles([...bundles])
  return enabled
}

/** One command argument, quoted for the shell pnpm is reached through. */
function quoteArg(arg: string): string {
  return /^[A-Za-z0-9@./:=_~+-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`
}

function runPnpmRaw(args: string[], onLine?: (line: string) => void): Promise<string> {
  const root = pluginRoot()
  const line = ['pnpm', ...args].map(quoteArg).join(' ')
  return new Promise((settle, fail) => {
    const child = spawn(line, { cwd: root, shell: true, env: process.env, windowsHide: true })
    let output = ''
    let carry = ''
    const append = (chunk: Buffer): void => {
      const text = chunk.toString()
      output = (output + text).slice(-OUTPUT_LIMIT)
      if (onLine === undefined) return
      const parts = (carry + text).split('\n')
      carry = parts.pop() ?? ''
      for (const part of parts) if (part.trim() !== '') onLine(part.trimEnd())
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => {
      child.kill()
      fail(new Error(`pnpm ${args[0] ?? ''} timed out`))
    }, INSTALL_TIMEOUT_MS)
    child.on('error', (error) => {
      clearTimeout(timer)
      if (carry !== '' && onLine !== undefined) onLine(carry)
      fail(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (carry !== '' && onLine !== undefined) onLine(carry)
      if (code === 0) settle(output)
      else fail(new Error(`pnpm ${args[0] ?? ''} failed (${String(code)}):\n${output}`))
    })
  })
}

async function runPnpm(args: string[]): Promise<string> {
  await ensureRoot()
  return await runPnpmRaw(args)
}

/** Install one spec (registry, local path, git, or tarball), then refuse a
 *  package that does not declare the lucky-agent tag and a browser entry. */
export interface InstallResult {
  output: string
  plugin: InstalledPlugin | null
  /** Build scripts pnpm skipped and the user must allow. */
  pendingBuilds: string[]
}

export async function installPlugin(raw: string, requestId?: string): Promise<InstallResult> {
  const parsed = parseInstallSpec(raw)
  const emitState = (state: string): void => {
    if (requestId !== undefined) bus.emit('plugin-manager:install-state', { requestId, state })
  }
  const onLine = (line: string): void => {
    if (requestId !== undefined) bus.emit('plugin-manager:install-log', { requestId, line })
  }
  const before = new Set(Object.keys((await ensureRoot()).dependencies ?? {}))
  emitState('installing')
  const output = await runPnpmRaw(['add', parsed.spec], onLine)
  emitState('applying')
  const after = await ensureRoot()
  const added = Object.keys(after.dependencies ?? {}).filter(name => !before.has(name))
  const plugins = await listPlugins()
  const rows = added.length > 0
    ? plugins.filter(plugin => added.includes(plugin.id))
    : plugins.filter(plugin => parsed.kind === 'registry' && plugin.id === parsed.name)
  if (rows.length === 0) {
    // A path/git/tarball spec that is already installed makes `pnpm add` a
    // no-op, so no dependency key was added; resolve the existing row instead
    // of reporting a false rejection.
    const existing = await listPlugins()
    const match = existing.find((plugin) => {
      if (parsed.kind === 'path') return resolve(plugin.dir) === resolve(parsed.path)
      return parsed.kind === 'registry' && plugin.id === parsed.name
    })
    if (match !== undefined) {
      return { output, plugin: match, pendingBuilds: await recordPendingBuilds(pluginRoot(), output) }
    }
    if (added.length > 0) await runPnpm(['remove', ...added]).catch(() => undefined)
    throw new Error(`not a lucky plugin (missing a lucky.client, a host entry, or a lucky.bundle.patch): ${raw}`)
  }
  const hostWithoutBundle = rows.find(row => row.hostEntry !== undefined
    && (row.bundlePatches === undefined || row.bundlePatches.length === 0))
  if (hostWithoutBundle !== undefined) {
    if (added.length > 0) await runPnpm(['remove', ...added]).catch(() => undefined)
    throw new Error(`host plugin ${hostWithoutBundle.id} must declare lucky.bundle.patch`)
  }
  const bundles = (await ensureRoot()).lucky?.profile?.bundles ?? []
  const next = [...new Set([...bundles, ...rows.flatMap(row => row.bundlePatches === undefined ? [] : [row.id])])]
  if (next.length !== bundles.length) await setBundles(next)
  return {
    output,
    plugin: rows[0] ?? null,
    pendingBuilds: await recordPendingBuilds(pluginRoot(), output),
  }
}

/** Build scripts currently waiting for the user's decision. */
export async function listPendingBuilds(): Promise<string[]> {
  return await readPendingBuilds(pluginRoot())
}

/** Allow the named build scripts, then run the install that executes them. */
export async function approvePendingBuilds(names: string[]): Promise<{ output: string; pendingBuilds: string[] }> {
  await approveBuilds(pluginRoot(), names)
  const output = await runPnpm(['install'])
  return { output, pendingBuilds: await readPendingBuilds(pluginRoot()) }
}

/** Remove one installed plugin. */
export async function removePlugin(id: string): Promise<string> {
  const manifest = await ensureRoot()
  if (!Object.hasOwn(manifest.dependencies ?? {}, id)) throw new Error(`not installed: ${id}`)
  const output = await runPnpm(['remove', id])
  const bundles = (await ensureRoot()).lucky?.profile?.bundles ?? []
  if (bundles.includes(id)) await setBundles(bundles.filter(bundle => bundle !== id))
  return output
}

/** Update one installed plugin, or every plugin when `id` is omitted. */
export async function updatePlugin(id?: string): Promise<string> {
  const output = await runPnpm(id === undefined ? ['update'] : ['update', id])
  const installed = await listPlugins()
  const bundles = new Set((await ensureRoot()).lucky?.profile?.bundles ?? [])
  for (const plugin of installed) {
    if (id !== undefined && plugin.id !== id) continue
    if (plugin.bundlePatches !== undefined && plugin.bundlePatches.length > 0) bundles.add(plugin.id)
    else if (id !== undefined) bundles.delete(id)
  }
  await setBundles([...bundles])
  return output
}

/** The installed and available versions of one plugin. */
export async function listVersions(id: string): Promise<PluginVersions> {
  const installed = (await listPlugins()).find(plugin => plugin.id === id)?.version ?? null
  const output = await runPnpm(['view', id, 'versions', '--json'])
  const trimmed = output.trim()
  const start = trimmed.search(/["[]/u)
  const parsed = start === -1 ? null : JSON.parse(trimmed.slice(start)) as unknown
  const versions = Array.isArray(parsed)
    ? parsed.filter((version): version is string => typeof version === 'string')
    : typeof parsed === 'string' ? [parsed] : []
  return { installed, versions, latest: versions.at(-1) ?? null }
}

/** Search the npm registry for packages tagged `lucky-agent`. */
export async function searchPlugins(query: string): Promise<PluginSearchRow[]> {
  const text = `keywords:${PLUGIN_TAG} ${query}`.trim()
  const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(text)}&size=20`
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`registry search failed: HTTP ${res.status}`)
  const body = await res.json() as {
    objects?: Array<{
      package?: { name?: unknown; version?: unknown; description?: unknown; publisher?: { username?: unknown } }
    }>
  }
  return (body.objects ?? []).flatMap((object) => {
    const pkg = object.package
    if (!pkg || typeof pkg.name !== 'string') return []
    return [{
      id: pkg.name,
      version: typeof pkg.version === 'string' ? pkg.version : '',
      ...(typeof pkg.description === 'string' && pkg.description !== '' ? { description: pkg.description } : {}),
      ...(typeof pkg.publisher?.username === 'string' ? { publisher: pkg.publisher.username } : {}),
    }]
  })
}

/** The manifest row the web shells consume for one installed plugin. */
export function bundleUrl(id: string): string {
  return `/client-plugins/${encodeURIComponent(id)}/client.js`
}
