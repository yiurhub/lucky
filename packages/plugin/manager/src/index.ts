/** Lucky-agent plugin profile — dsh's active profile and its bundle design.
 *
 *  Lucky plugins are ordinary dsh profile packages in the profile the dsh host
 *  boots (`$DSH_HOME/profiles/web` for the browser web head,
 *  `$DSH_HOME/profiles/desktop` under the desktop shell): dependencies sit in
 *  the profile manifest, the host half is a dsh bundle patch
 *  (`dsh.bundle.patch`) composed by dsh's own profile loader, and the browser
 *  half is lucky's `lucky.client` / `lucky.windows` faces. Installation,
 *  removal, updates and bundle selection belong to dsh's PluginManager; this
 *  module only reads the profile's lucky faces for the browser route, searches
 *  the npm registry, and migrates the pre-profile lucky roots. */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { activeProfileName, getLuckyDir } from '@lucky/home-paths'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { readProfileManifest, writeProfileManifest } from '@deepseek-ai/dsh-app-boot'
import type { ClientPluginWindowSpec } from '@lucky/contracts/client-plugins.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('plugin-manager')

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
  /** Absolute paths of the bundle patch files (`dsh.bundle.patch`). */
  bundlePatches?: string[]
  windows?: ClientPluginWindowSpec[]
  /** Selected in the profile's `dsh.profile.bundles`; a package without a
   *  bundle patch has nothing to select and reads as enabled. */
  enabled: boolean
}

/** One registry search hit. */
export interface PluginSearchRow {
  id: string
  version: string
  description?: string
  publisher?: string
}

interface ProfileManifest {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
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
    windows?: unknown
  }
  dsh?: {
    bundle?: { patch?: unknown }
  }
}

/** The active lucky plugin profile — dsh's profile form for this process:
 *  `$DSH_HOME/profiles/desktop` under the desktop shell,
 *  `$DSH_HOME/profiles/web` under the browser web head. The same profile the
 *  dsh host boots and dsh's PluginManager manages. */
export function pluginRoot(): string {
  return join(dshHomePath('profiles'), activeProfileName())
}

/** The active profile directory, for callers that show where plugins live. */
export function pluginRootPath(): string {
  return pluginRoot()
}

function readManifest(root: string): ProfileManifest {
  try {
    return readProfileManifest('lucky', root)
  } catch {
    return {}
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return null
  }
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

/** Bundle patch files from dsh's `dsh.bundle.patch` face (one path or a list),
 *  resolved inside the package directory. */
function bundlePatches(pkg: PackageJson, dir: string): string[] {
  const declared = pkg.dsh?.bundle?.patch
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

/** A package that belongs to lucky's plugin ecosystem rather than dsh's own
 *  bundle catalog: it declares lucky manifest fields or carries the
 *  `lucky-agent` search tag. */
function isLuckyPackage(pkg: PackageJson): boolean {
  if (pkg.lucky !== undefined) return true
  return Array.isArray(pkg.keywords) && pkg.keywords.includes(PLUGIN_TAG)
}

/** Every installed lucky plugin in the active profile, ordered by package name. */
export function listPlugins(): InstalledPlugin[] {
  const root = pluginRoot()
  const manifest = readManifest(root)
  const bundles = new Set(manifest.dsh?.profile?.bundles ?? [])
  const rows: InstalledPlugin[] = []
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    const dir = packageDir(root, name, spec)
    if (dir === null) continue
    const pkg = readJson(join(dir, 'package.json')) as PackageJson | null
    if (pkg === null || !isLuckyPackage(pkg)) continue
    const client = clientEntry(pkg)
    const host = nodeEntry(pkg)
    const file = client === null ? null : resolve(dir, client)
    const hostEntry = host === null ? null : resolve(dir, host)
    const validFile = file !== null && file.startsWith(`${resolve(dir)}${sep}`) && existsSync(file)
    const validHost = hostEntry !== null && hostEntry.startsWith(`${resolve(dir)}${sep}`) && existsSync(hostEntry)
    const patches = bundlePatches(pkg, dir)
    if (!validFile && !validHost && patches.length === 0 && pkg.lucky === undefined) continue
    const windows = Array.isArray(pkg.lucky?.windows) ? pkg.lucky.windows.filter(isWindowSpec) : []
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

/** Adopt the lucky-invented profile roots of earlier builds into the active
 *  dsh profile once: `~/.lucky/profiles/default` (and the temporary
 *  `web`/`desktop` forms) plus the older `~/.lucky/plugins`. Their dependency
 *  declarations merge into the dsh profile manifest; a bundle selection joins
 *  `dsh.profile.bundles` only when the installed package declares dsh's own
 *  `dsh.bundle.patch` face. pnpm installs the merged dependencies, then the
 *  legacy roots are dropped. */
export function migrateLegacyLuckyProfile(targetDir: string): void {
  const legacyRoots = [
    join(getLuckyDir(), 'profiles', 'default'),
    join(getLuckyDir(), 'profiles', 'web'),
    join(getLuckyDir(), 'profiles', 'desktop'),
    join(getLuckyDir(), 'plugins'),
  ].filter(dir => resolve(dir) !== resolve(targetDir) && existsSync(join(dir, 'package.json')))
  if (legacyRoots.length === 0) return
  const manifest = readManifest(targetDir)
  manifest.dependencies ??= {}
  manifest.dsh ??= {}
  manifest.dsh.profile ??= {}
  manifest.dsh.profile.bundles ??= []
  const selected = manifest.dsh.profile.bundles
  let added = false
  const bundleCandidates = new Set<string>()
  for (const legacy of legacyRoots) {
    const source = readJson(join(legacy, 'package.json')) as {
      dependencies?: Record<string, unknown>
      lucky?: { profile?: { bundles?: unknown } }
    } | null
    if (source === null) continue
    for (const [name, spec] of Object.entries(source.dependencies ?? {})) {
      if (typeof spec === 'string' && !Object.hasOwn(manifest.dependencies, name)) {
        manifest.dependencies[name] = spec
        added = true
      }
    }
    const bundles = source.lucky?.profile?.bundles
    if (Array.isArray(bundles)) for (const name of bundles) if (typeof name === 'string') bundleCandidates.add(name)
  }
  writeProfileManifest(targetDir, manifest)
  if (added) {
    try {
      execFileSync('pnpm', ['install'], { cwd: targetDir, stdio: 'ignore', shell: true })
    } catch (e) {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, 'legacy lucky plugin install failed — keeping the old roots')
      return
    }
  }
  let changed = false
  for (const name of bundleCandidates) {
    if (selected.includes(name)) continue
    const dir = packageDir(targetDir, name, manifest.dependencies[name] ?? '')
    if (dir === null) continue
    const pkg = readJson(join(dir, 'package.json')) as PackageJson | null
    if (pkg !== null && bundlePatches(pkg, dir).length > 0) {
      selected.push(name)
      changed = true
    }
  }
  if (changed) writeProfileManifest(targetDir, manifest)
  for (const legacy of legacyRoots) rmSync(legacy, { recursive: true, force: true })
  log.info({ merged: legacyRoots.length, bundles: selected.length }, 'legacy lucky plugin roots migrated into the dsh profile')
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
