/** Lucky-agent plugin profile — dsh's active profile and its bundle design.
 *
 *  Lucky plugins are ordinary dsh profile packages in the profile the dsh host
 *  boots (`$DSH_HOME/profiles/web` for the browser web head,
 *  `$DSH_HOME/profiles/desktop` under the desktop shell): dependencies sit in
 *  the profile manifest, the host half is a dsh bundle patch
 *  (`dsh.bundle.patch`) composed by dsh's own profile loader, and the browser
 *  half is lucky's `lucky.client` / `lucky.windows` faces. Installation,
 *  removal, updates and bundle selection belong to dsh's PluginManager; this
 *  module only reads the profile's lucky faces for the browser route and
 *  searches the npm registry. */

import { createHash } from 'node:crypto'
import { readFileSync, statSync, type Stats } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { activeProfileName } from '@lucky/home-paths'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import type { ClientPluginManifest, ClientPluginWindowSpec } from '@lucky/contracts/client-plugins.js'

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
  /** Revision of the browser bundle artifact (dsh's mtime/ctime/size hash). */
  clientRev?: string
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

let manifestMemo: { root: string; sig: string; value: ProfileManifest } | undefined

function statSig(path: string): string | null {
  try {
    const st = statSync(path)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

function statFile(path: string): Stats | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

function fileExists(path: string): boolean {
  return statFile(path) !== null
}

function readManifest(root: string): ProfileManifest {
  const sig = statSig(join(root, 'package.json'))
  if (sig === null) {
    if (manifestMemo?.root === root) manifestMemo = undefined
    return {}
  }
  if (manifestMemo?.root === root && manifestMemo.sig === sig) return manifestMemo.value
  try {
    const value = readProfileManifest('lucky', root) as ProfileManifest
    manifestMemo = { root, sig, value }
    return value
  } catch {
    return {}
  }
}

const jsonMemo = new Map<string, { sig: string; value: unknown }>()

function readJson(path: string): unknown {
  const sig = statSig(path)
  if (sig === null) {
    jsonMemo.delete(path)
    return null
  }
  const hit = jsonMemo.get(path)
  if (hit !== undefined && hit.sig === sig) return hit.value
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (jsonMemo.size >= 512) jsonMemo.clear()
    jsonMemo.set(path, { sig, value })
    return value
  } catch {
    jsonMemo.delete(path)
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
  const base = resolve(dir)
  return files
    .map(file => resolve(dir, file))
    .filter(file => file.startsWith(`${base}${sep}`) && fileExists(file))
}

function isWindowSpec(value: unknown): value is ClientPluginWindowSpec {
  const w = value as Partial<ClientPluginWindowSpec> | null
  return w !== null && typeof w === 'object'
    && typeof w.id === 'string' && typeof w.title === 'string'
    && typeof w.width === 'number' && typeof w.height === 'number'
}

/** A dependency pnpm recorded as a tarball, not a local package directory. */
const TARBALL_DEP = /\.(?:tgz|tar\.gz)(?:#.*)?$/i

function packageDir(root: string, name: string, spec: string): string {
  const local = /^(file|link):(.*)$/s.exec(spec)
  const path = local?.[2] ?? ''
  return local !== null && !TARBALL_DEP.test(path)
    ? resolve(root, path.replace(/^~(?=$|[\\/])/, () => homedir()))
    : join(root, 'node_modules', ...name.split('/'))
}

/** A package that belongs to lucky's plugin ecosystem rather than dsh's own
 *  bundle catalog: it declares lucky manifest fields or carries the
 *  `lucky-agent` search tag. */
export function isLuckyPluginManifest(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const pkg = value as { lucky?: unknown; keywords?: unknown }
  if (pkg.lucky !== undefined) return true
  return Array.isArray(pkg.keywords) && pkg.keywords.includes(PLUGIN_TAG)
}

/** Whether a local package directory's manifest declares a lucky plugin face. */
export function isLuckyPluginDir(dir: string): boolean {
  return isLuckyPluginManifest(readJson(join(dir, 'package.json')))
}

const DETAIL_MAX_CHARS = 64 * 1024
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u

/** Read a built-in lucky package's README (the active language's file first)
 *  as a markdown document without BOM or leading YAML front matter; undefined
 *  when the package or its README cannot be read. */
export function readBuiltinReadme(id: string, language: string): { path: string; markdown: string } | undefined {
  let dir: string
  try {
    const require = createRequire(import.meta.url)
    dir = dirname(require.resolve(`${id}/package.json`))
  } catch {
    return undefined
  }
  const files = language.toLowerCase().startsWith('zh')
    ? ['README.zh.md', 'README.md']
    : ['README.md', 'README.zh.md']
  for (const file of files) {
    try {
      const markdown = readFileSync(join(dir, file), 'utf8').replace(/^\uFEFF/u, '').replace(FRONT_MATTER, '')
      if (markdown.trim() === '') continue
      return { path: file, markdown: markdown.length > DETAIL_MAX_CHARS ? `${markdown.slice(0, DETAIL_MAX_CHARS)}\n…` : markdown }
    } catch {
      /* try the next README file */
    }
  }
  return undefined
}

const DEFAULT_REGISTRY = 'https://registry.npmjs.org/'

/** Whether one published npm version's manifest declares a lucky plugin face.
 *  Reads the registry's per-version manifest; unreachable registries throw. */
export async function isLuckyRegistryPlugin(name: string, version: string, registry: string | null): Promise<boolean> {
  const base = (registry ?? DEFAULT_REGISTRY).replace(/\/?$/u, '/')
  const segment = name.startsWith('@')
    ? `@${encodeURIComponent(name.slice(1))}`
    : encodeURIComponent(name)
  const url = `${base}${segment}/${encodeURIComponent(version)}`
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`registry manifest failed: HTTP ${res.status}`)
  return isLuckyPluginManifest(await res.json())
}

/** Every installed lucky plugin in the active profile, ordered by package name. */
export function listPlugins(): InstalledPlugin[] {
  const root = pluginRoot()
  const manifest = readManifest(root)
  const bundles = new Set(manifest.dsh?.profile?.bundles ?? [])
  const rows: InstalledPlugin[] = []
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    const dir = packageDir(root, name, spec)
    const pkg = readJson(join(dir, 'package.json')) as PackageJson | null
    if (pkg === null || !isLuckyPluginManifest(pkg)) continue
    const client = clientEntry(pkg)
    const host = nodeEntry(pkg)
    const file = client === null ? null : resolve(dir, client)
    const hostEntry = host === null ? null : resolve(dir, host)
    const base = resolve(dir)
    const validFile = file !== null && file.startsWith(`${base}${sep}`) && fileExists(file)
    const validHost = hostEntry !== null && hostEntry.startsWith(`${base}${sep}`) && fileExists(hostEntry)
    const patches = bundlePatches(pkg, dir)
    if (!validFile && !validHost && patches.length === 0 && pkg.lucky === undefined) continue
    const windows = Array.isArray(pkg.lucky?.windows) ? pkg.lucky.windows.filter(isWindowSpec) : []
    const clientFile = validFile ? file : null
    const fileStat = clientFile === null ? null : statFile(clientFile)
    rows.push({
      id: name,
      version: typeof pkg.version === 'string' ? pkg.version : '0.0.0',
      ...(typeof pkg.description === 'string' && pkg.description !== '' ? { description: pkg.description } : {}),
      spec,
      dir,
      ...(clientFile === null ? {} : { file: clientFile }),
      ...(fileStat === null ? {} : { clientRev: artifactRevision(fileStat) }),
      ...(validHost ? { hostEntry } : {}),
      ...(patches.length > 0 ? { bundlePatches: patches } : {}),
      ...(windows.length > 0 ? { windows } : {}),
      enabled: patches.length === 0 || bundles.has(name),
    })
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id))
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

/** Revision length dsh's client-modules uses for artifact/url hashes. */
const REVISION_LENGTH = 12

function shortHash(input: string): string {
  return createHash('sha1').update(input).digest('hex').slice(0, REVISION_LENGTH)
}

function framedHash(domain: string, parts: readonly string[]): string {
  const hash = createHash('sha1').update(domain).update('\0')
  for (const part of parts) hash.update(`${String(Buffer.byteLength(part))}:`).update(part)
  return hash.digest('hex').slice(0, REVISION_LENGTH)
}

/** dsh's client artifact revision: a framed hash over the bundle's
 *  filesystem metadata (mtimeMs, ctimeMs, size) — no content read. */
export function artifactRevision(stat: { mtimeMs: number; ctimeMs: number; size: number }): string {
  return framedHash('plugin-artifact', [String(stat.mtimeMs), String(stat.ctimeMs), String(stat.size)])
}

/** The revisioned bundle URL the web shells consume for one installed plugin. */
export function bundleUrl(id: string, rev?: string): string {
  const path = `/client-plugins/${encodeURIComponent(id)}/client.js`
  return rev === undefined ? path : `${path}?rev=${encodeURIComponent(rev)}`
}

/** The complete client plugin graph the backend publishes: every installed
 *  plugin row plus the anchor over them (dsh's boot-graph shape). */
export function clientPluginGraph(): ClientPluginManifest {
  const plugins = listPlugins()
    .filter((plugin): plugin is InstalledPlugin & { file: string; clientRev: string } =>
      plugin.file !== undefined && plugin.clientRev !== undefined)
    .map(({ id, clientRev, windows }) => ({
      id,
      url: bundleUrl(id, clientRev),
      rev: clientRev,
      ...(windows === undefined ? {} : { windows }),
    }))
  return { rev: shortHash(JSON.stringify(plugins)), plugins }
}
