/** dsh agent layer update provider: checks the dsh npm release line and stages
 *  the newer `@deepseek-ai` package family into a user-owned overlay that the
 *  backend's module-resolution hook loads ahead of the bundled closure. */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { maxSatisfying, satisfies } from 'semver'
import type {
  AgentUpdateApplication,
  AgentUpdateCheck,
  AgentUpdateCheckOptions,
  AgentUpdatePreparation,
  AgentUpdatePrepareOptions,
  AgentUpdateProvider,
} from '@lucky/agent-contract'
import { getLuckyDir } from '@lucky/home-paths'

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const RELEASE_PACKAGE = '@deepseek-ai/dsh'
const FETCH_TIMEOUT_MS = 30_000
/** Retries for transient connect/read failures against the npm registry/CDN. */
const FETCH_ATTEMPTS = 5
const RETRY_BASE_MS = 300
const RETRY_MAX_MS = 2_400
const CONCURRENCY = 6

interface DshManifest {
  name?: unknown
  version?: unknown
}

interface DistInfo {
  tarball?: unknown
  integrity?: unknown
  shasum?: unknown
}

interface VersionManifest {
  dist?: DistInfo
  dependencies?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
  peerDependenciesMeta?: Record<string, { optional?: unknown } | undefined>
  optionalDependencies?: Record<string, unknown>
}

interface Packument {
  versions?: Record<string, VersionManifest | undefined>
}

/** One package the overlay must provide: a resolved version installed at
 *  `installPath` inside the overlay's `node_modules` (nested on conflict). */
interface PlannedPackage {
  readonly name: string
  readonly version: string
  readonly dist: DistInfo
  readonly installPath: string
}

interface RequirementSource {
  readonly parentPath: string | null
  readonly parentName: string
}

/** `ready.json` of a complete staging tree. `manifest` maps every install path
 *  to its exact version; the boot preload validates the tree against it so a
 *  partial or legacy staging never shadows the bundled closure. */
export interface StagedAgentRelease {
  readonly id: 'dsh'
  readonly version: string
  readonly packages: number
  readonly manifest: Record<string, string>
  readonly stagedAt: number
}

interface ParsedVersion {
  readonly numbers: readonly [number, number, number]
  readonly prerelease?: string
}

function parseVersion(value: string): ParsedVersion | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value)
  if (match === null) return undefined
  const groups = match as unknown as readonly (string | undefined)[]
  const prerelease = groups[4]
  return {
    numbers: [Number(groups[1]), Number(groups[2]), Number(groups[3])],
    ...(prerelease === undefined ? {} : { prerelease }),
  }
}

/** Semver precedence: release numbers first, then prerelease fields. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) return 0
  for (let index = 0; index < 3; index += 1) {
    const diff = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0)
    if (diff !== 0) return diff
  }
  if (a.prerelease === undefined || b.prerelease === undefined) {
    if (a.prerelease === b.prerelease) return 0
    return a.prerelease === undefined ? 1 : -1
  }
  const leftFields = a.prerelease.split('.') as readonly (string | undefined)[]
  const rightFields = b.prerelease.split('.') as readonly (string | undefined)[]
  for (let index = 0; index < Math.max(leftFields.length, rightFields.length); index += 1) {
    const leftField = leftFields[index]
    const rightField = rightFields[index]
    if (leftField === undefined) return -1
    if (rightField === undefined) return 1
    if (leftField === rightField) continue
    const leftNumeric = /^\d+$/u.test(leftField)
    const rightNumeric = /^\d+$/u.test(rightField)
    if (leftNumeric && rightNumeric) return Number(leftField) - Number(rightField)
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftField < rightField ? -1 : 1
  }
  return 0
}

/** Package scope directory and node_modules root of the installed dsh closure. */
function installedClosure(): { scopeDir: string; nodeModulesRoot: string } | undefined {
  try {
    const manifest = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json')
    const scopeDir = dirname(dirname(manifest))
    return { scopeDir, nodeModulesRoot: dirname(scopeDir) }
  } catch {
    return undefined
  }
}

/** Installed dsh agent-layer version, from the bundled runtime manifest. */
export function readInstalledDshVersion(): string | undefined {
  try {
    const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DshManifest
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function encodedPackage(name: string): string {
  return name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}

interface HttpStatusError extends Error {
  readonly httpStatus: number
}

function httpStatusError(url: string, status: number): HttpStatusError {
  return Object.assign(new Error(`npm registry answered HTTP ${String(status)} for ${url}`), { httpStatus: status })
}

/** Turn a final fetch/stream failure into a message that keeps the underlying
 *  cause (ECONNRESET, UND_ERR_CONNECT_TIMEOUT, …) and matches the client's
 *  network-error copy instead of a bare "fetch failed". */
function networkFailure(url: string, error: unknown): Error {
  if (error instanceof Error && 'httpStatus' in error) return error
  const message = error instanceof Error ? error.message : String(error)
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined
  const code = cause === undefined ? undefined : (cause as { code?: unknown }).code
  const detail = cause === undefined
    ? message
    : `${message}: ${cause.message}${typeof code === 'string' ? ` (${code})` : ''}`
  if (/^(?:fetch failed|other side closed|terminated|socket|connect|read ECONN|ECONN|UND_ERR|The operation was aborted)/iu.test(message)) {
    return new Error(`fetch failed for ${url}: ${detail}`)
  }
  return error instanceof Error ? error : new Error(message)
}

function retryDelay(attempt: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)
}

async function waitBeforeRetry(attempt: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('agent update aborted')
  await new Promise<void>((resolve) => { setTimeout(resolve, retryDelay(attempt)) })
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  let lastError: unknown
  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('agent update aborted')
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/vnd.npm.install-v1+json' },
        signal: requestSignal(signal),
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        const error = httpStatusError(url, response.status)
        if (response.status !== 429) throw error
        lastError = error
      } else {
        return await response.json()
      }
    } catch (error) {
      if (error instanceof Error && 'httpStatus' in error && (error as HttpStatusError).httpStatus !== 429) throw error
      if (signal?.aborted) throw error
      lastError = error
    }
    if (attempt < FETCH_ATTEMPTS - 1) await waitBeforeRetry(attempt, signal)
  }
  throw networkFailure(url, lastError)
}

let registryMemo: string | undefined

/** npm registry the configured package manager uses: env override, then the
 *  user's .npmrc `registry=`, then the public npm registry. Mirrors follow
 *  .npmrc just like pnpm/npm so updates work behind a configured mirror. */
export function npmRegistry(): string {
  if (registryMemo !== undefined) return registryMemo
  const env = process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY
  if (typeof env === 'string' && /^https?:\/\//u.test(env.trim())) {
    registryMemo = env.trim().replace(/\/+$/u, '')
    return registryMemo
  }
  try {
    const npmrcPath = process.env.npm_config_userconfig ?? join(homedir(), '.npmrc')
    const npmrc = readFileSync(npmrcPath, 'utf8')
    let found: string | undefined
    for (const line of npmrc.split(/\r?\n/u)) {
      const match = /^\s*registry\s*=\s*(\S+)\s*$/u.exec(line)
      if (match?.[1] !== undefined) found = match[1]
    }
    if (found !== undefined && /^https?:\/\//u.test(found)) {
      registryMemo = found.replace(/\/+$/u, '')
      return registryMemo
    }
  } catch {
    // no readable .npmrc → public registry
  }
  registryMemo = DEFAULT_REGISTRY
  return registryMemo
}

async function fetchPackument(name: string, signal?: AbortSignal): Promise<Packument> {
  const value = await fetchJson(`${npmRegistry()}/${encodedPackage(name)}`, signal)
  return typeof value === 'object' && value !== null ? value : {}
}

/** Installed `@deepseek-ai` packages that carry the current dsh release version. */
function releaseFamilyPackages(scopeDir: string, currentVersion: string): string[] {
  const names: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(scopeDir)
  } catch {
    return names
  }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue
    const dir = join(scopeDir, entry)
    try {
      if (!statSync(dir).isDirectory()) continue
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as DshManifest
      if (manifest.version !== currentVersion) continue
      const name = typeof manifest.name === 'string' ? manifest.name : `@deepseek-ai/${entry}`
      if (name.startsWith('@deepseek-ai/')) names.push(name)
    } catch {
      // A package whose manifest is unreadable is not part of the update set.
    }
  }
  return names.sort()
}

function stagingDir(version: string): string {
  return join(getLuckyDir(), 'agent-updates', 'dsh', version)
}

/** Read and validate a staging tree's ready record. A legacy or partial
 *  staging (no manifest, wrong shape) reads as absent and is restaged. */
export function readStagedRelease(dir: string): StagedAgentRelease | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'ready.json'), 'utf8')) as {
      id?: unknown
      version?: unknown
      packages?: unknown
      stagedAt?: unknown
      manifest?: unknown
    }
    if (parsed.id !== 'dsh' || typeof parsed.version !== 'string') return undefined
    if (typeof parsed.packages !== 'number' || typeof parsed.stagedAt !== 'number') return undefined
    const rawManifest = parsed.manifest
    if (rawManifest === null || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) return undefined
    const manifest: Record<string, string> = {}
    for (const [installPath, version] of Object.entries(rawManifest)) {
      if (typeof version !== 'string') return undefined
      manifest[installPath] = version
    }
    if (Object.keys(manifest).length === 0) return undefined
    return { id: 'dsh', version: parsed.version, packages: parsed.packages, manifest, stagedAt: parsed.stagedAt }
  } catch {
    return undefined
  }
}

function readyMarker(dir: string): boolean {
  return existsSync(join(dir, 'node_modules')) && readStagedRelease(dir) !== undefined
}

/** Installed version of one package in the bundled closure (top-level layout). */
function installedVersion(nodeModulesRoot: string, name: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(nodeModulesRoot, ...name.split('/'), 'package.json'), 'utf8')) as DshManifest
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

/** Platform and architecture tokens of a platform-specific optional package
 *  name (npm's os/cpu filter expressed by the package's own name). */
const PLATFORM_TOKENS = new Set(['darwin', 'linux', 'win32', 'freebsd', 'openbsd', 'android', 'wasm32', 'wasm'])
const ARCH_TOKENS = new Set(['x64', 'arm64', 'ia32', 'arm', 'ppc64', 'riscv64', 'loong64', 's390x'])

/** Whether an optional dependency targets this host; an optionless name is a
 *  regular dependency and always applies. */
function optionalAppliesToHost(name: string): boolean {
  const parts = name.slice(name.lastIndexOf('/') + 1).split('-')
  const platforms = parts.filter(part => PLATFORM_TOKENS.has(part))
  if (platforms.length === 0) return true
  if (!platforms.includes(process.platform)) return false
  const archs = parts.filter(part => ARCH_TOKENS.has(part))
  return archs.length === 0 || archs.includes(process.arch)
}

/** Pick the npm release satisfying `range`: an exact published version first,
 *  then the highest published version semver admits for the range. */
function resolveVersion(packument: Packument, range: string): string | undefined {
  const versions = packument.versions ?? {}
  if (versions[range] !== undefined) return range
  try {
    return maxSatisfying(Object.keys(versions), range) ?? undefined
  } catch {
    return undefined
  }
}

async function eachLimit<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed) return
      const index = next
      next += 1
      if (index >= items.length) return
      try {
        await fn(items[index], index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  const rejected = results.find(result => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
}

function readOctal(buffer: Buffer, offset: number, length: number): number {
  const text = buffer.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/u, '').trim()
  return text === '' ? 0 : Number.parseInt(text, 8)
}

function readString(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/u, '')
}

interface PaxRecord {
  readonly path?: string
}

function paxPath(data: Buffer): PaxRecord {
  let offset = 0
  let path: string | undefined
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(data.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq !== -1 && record.slice(0, eq) === 'path') path = record.slice(eq + 1)
    offset += length
  }
  return { ...(path === undefined ? {} : { path }) }
}

/** Extract one npm tarball (`.tgz`) under `destDir`, stripping the `package/` prefix. */
export function extractTarball(archive: Buffer, destDir: string): void {
  const tar = gunzipSync(archive)
  const root = resolve(destDir)
  mkdirSync(root, { recursive: true })
  let offset = 0
  let pendingPath: string | undefined
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const size = readOctal(header, 124, 12)
    const type = String.fromCharCode(header[156])
    const dataStart = offset + 512
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === 'x' || type === 'g') {
      const pax = paxPath(data)
      if (type === 'x' && pax.path !== undefined) pendingPath = pax.path
      continue
    }
    if (type === 'L') {
      pendingPath = data.toString('utf8').replace(/\0+$/u, '')
      continue
    }
    const name = pendingPath ?? readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    pendingPath = undefined
    const combined = prefix === '' ? name : `${prefix}/${name}`
    const relative = combined.startsWith('package/') ? combined.slice('package/'.length) : combined
    if (relative === '' || relative === 'package') continue
    const target = resolve(root, relative)
    if (target !== root && !target.startsWith(`${root}${sep}`)) throw new Error(`agent update: archive path escapes staging: ${relative}`)
    if (type === '5') {
      mkdirSync(target, { recursive: true })
      continue
    }
    if (type === '0' || type === '\0') {
      mkdirSync(dirname(target), { recursive: true })
      const mode = readOctal(header, 100, 8) & 0o777
      writeFileSync(target, data, { mode })
    }
  }
}

function verifyTarball(archive: Buffer, dist: DistInfo | undefined, name: string): void {
  const integrity = typeof dist?.integrity === 'string' ? dist.integrity : undefined
  if (integrity !== undefined) {
    const entries = integrity.split(/\s+/u).map((entry) => {
      const match = /^(sha\d+|sha1)-([A-Za-z0-9+/=]+)$/u.exec(entry)
      if (match === null) return undefined
      const groups = match as unknown as readonly (string | undefined)[]
      if (groups[1] === undefined || groups[2] === undefined) return undefined
      return { algorithm: groups[1], digest: groups[2] }
    }).filter((entry): entry is { algorithm: string; digest: string } => entry !== undefined)
    let checked = false
    for (const entry of entries) {
      let actual: string
      try {
        actual = createHash(entry.algorithm).update(archive).digest('base64')
      } catch {
        continue
      }
      checked = true
      if (actual === entry.digest) return
    }
    if (checked) throw new Error(`agent update: integrity mismatch for ${name}`)
  }
  const shasum = typeof dist?.shasum === 'string' ? dist.shasum : undefined
  if (shasum !== undefined) {
    const actual = createHash('sha1').update(archive).digest('hex')
    if (actual !== shasum) throw new Error(`agent update: shasum mismatch for ${name}`)
  }
}

/** Resolve the target release into the exact set of overlay packages: every
 *  installed `@deepseek-ai` package at the target version plus its dependency
 *  and peer closure, staging a package only when the bundled closure's copy
 *  does not already satisfy the required range. Semver ranges decide (so a
 *  core package the release bumps, like cordis, is staged at the version the
 *  release needs), and conflicting requirements nest under the requiring
 *  package. */
async function collectReleasePlan(
  seed: readonly string[],
  version: string,
  nodeModulesRoot: string,
  signal?: AbortSignal,
): Promise<PlannedPackage[]> {
  const packuments = new Map<string, Promise<Packument>>()
  const loadPackument = (name: string): Promise<Packument> => {
    let pending = packuments.get(name)
    if (pending === undefined) {
      pending = fetchPackument(name, signal)
      packuments.set(name, pending)
    }
    return pending
  }
  const planned = new Map<string, PlannedPackage>()
  const locks = new Map<string, Promise<void>>()
  const queue: Array<{ planned: PlannedPackage; manifest: VersionManifest }> = []
  /** Serialize resolution per package name so concurrent requirements agree
   *  on one version and one install path. */
  const withNameLock = <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const previous = locks.get(name) ?? Promise.resolve()
    const next = previous.then(run, run)
    locks.set(name, next.then(() => undefined, () => undefined))
    return next
  }
  const resolveFrom = (parentPath: string | null, name: string): PlannedPackage | undefined => {
    let dir = parentPath
    while (dir !== null) {
      const nested = planned.get(`${dir}/node_modules/${name}`)
      if (nested !== undefined) return nested
      const marker = dir.lastIndexOf('/node_modules/')
      dir = marker === -1 ? null : dir.slice(0, marker)
    }
    return planned.get(name)
  }
  const requirePackage = (source: RequirementSource, name: string, range: string, optional: boolean): Promise<void> =>
    withNameLock(name, async () => {
      const existing = resolveFrom(source.parentPath, name)
      if (existing !== undefined) {
        if (satisfies(existing.version, range)) return
        if (existing.installPath !== name) {
          throw new Error(`agent update: ${source.parentName} requires ${name}@${range}, nested copy is ${existing.version}`)
        }
      }
      const bundled = installedVersion(nodeModulesRoot, name)
      if (bundled !== undefined && satisfies(bundled, range)) return
      const packument = await loadPackument(name)
      const resolved = resolveVersion(packument, range)
      const manifest = resolved === undefined ? undefined : packument.versions?.[resolved]
      if (resolved === undefined || manifest === undefined || typeof manifest.dist?.tarball !== 'string') {
        if (optional) return
        throw new Error(`agent update: ${name}@${range} required by ${source.parentName} is not published`)
      }
      const top = planned.get(name)
      let installPath = name
      if (top !== undefined && !satisfies(top.version, range)) {
        if (source.parentPath === null) {
          throw new Error(`agent update: conflicting versions required for ${name}: ${top.version} and ${resolved}`)
        }
        installPath = `${source.parentPath}/node_modules/${name}`
      }
      const entry: PlannedPackage = { name, version: resolved, dist: manifest.dist, installPath }
      planned.set(installPath, entry)
      queue.push({ planned: entry, manifest })
    })
  const addRequirements = async (source: RequirementSource, manifest: VersionManifest): Promise<void> => {
    const tasks: Promise<void>[] = []
    const add = (name: string, range: unknown, optional: boolean): void => {
      if (typeof range === 'string') tasks.push(requirePackage(source, name, range, optional))
    }
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) add(name, range, false)
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
      add(name, range, manifest.peerDependenciesMeta?.[name]?.optional === true)
    }
    for (const [name, range] of Object.entries(manifest.optionalDependencies ?? {})) {
      if (optionalAppliesToHost(name)) add(name, range, true)
    }
    await Promise.all(tasks)
  }
  const rootSource: RequirementSource = { parentPath: null, parentName: 'lucky' }
  await eachLimit(seed, CONCURRENCY, async (name) => {
    if (name !== RELEASE_PACKAGE) {
      const packument = await loadPackument(name)
      if (packument.versions?.[version] === undefined) return
    }
    await requirePackage(rootSource, name, version, name !== RELEASE_PACKAGE)
  })
  while (queue.length > 0) {
    const wave = queue.splice(0)
    await eachLimit(wave, CONCURRENCY, async ({ planned: entry, manifest }) => {
      await addRequirements({ parentPath: entry.installPath, parentName: `${entry.name}@${entry.version}` }, manifest)
    })
  }
  return [...planned.values()]
}

/** Verify the staged tree satisfies every required dependency range of the
 *  staged packages themselves (overlay copies first, bundled closure second).
 *  Fails loud so a broken overlay is never marked ready. */
function verifyStagedRelease(nodeModules: string, plan: readonly PlannedPackage[], bundledRoot: string): void {
  const byPath = new Map(plan.map(entry => [entry.installPath, entry]))
  const lookup = (parentPath: string, name: string): { version: string; source: string } | undefined => {
    let dir: string | null = parentPath
    while (dir !== null) {
      const nested = byPath.get(`${dir}/node_modules/${name}`)
      if (nested !== undefined) return { version: nested.version, source: nested.installPath }
      const marker = dir.lastIndexOf('/node_modules/')
      dir = marker === -1 ? null : dir.slice(0, marker)
    }
    const top = byPath.get(name)
    if (top !== undefined) return { version: top.version, source: top.installPath }
    const bundled = installedVersion(bundledRoot, name)
    return bundled === undefined ? undefined : { version: bundled, source: 'bundled closure' }
  }
  for (const entry of plan) {
    const dir = join(nodeModules, ...entry.installPath.split('/'))
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as DshManifest & VersionManifest
    if (manifest.name !== entry.name || manifest.version !== entry.version) {
      throw new Error(`agent update: staged ${entry.installPath} is ${String(manifest.name)}@${String(manifest.version)}, expected ${entry.name}@${entry.version}`)
    }
    const required: Array<[string, unknown]> = [
      ...Object.entries(manifest.dependencies ?? {}),
      ...Object.entries(manifest.peerDependencies ?? {}).filter(([dep]) => manifest.peerDependenciesMeta?.[dep]?.optional !== true),
    ]
    for (const [dep, range] of required) {
      if (typeof range !== 'string') continue
      const hit = lookup(entry.installPath, dep)
      if (hit === undefined || !satisfies(hit.version, range)) {
        throw new Error(`agent update: staged ${entry.name}@${entry.version} requires ${dep}@${range}, ${hit === undefined ? 'missing' : `found ${hit.version} (${hit.source})`}`)
      }
    }
  }
}

async function stagePackage(
  name: string,
  version: string,
  dist: DistInfo,
  destination: string,
  installPath: string,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  if (typeof dist.tarball !== 'string') throw new Error(`agent update: ${name}@${version} has no tarball`)
  const url = dist.tarball
  const packageDir = join(destination, ...installPath.split('/'))
  let best = 0
  const report = (fraction: number): void => {
    if (fraction <= best) return
    best = fraction
    onProgress?.(fraction)
  }
  let lastError: unknown
  for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('agent update aborted')
    try {
      const response = await fetch(url, { signal: requestSignal(signal) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw httpStatusError(url, response.status)
      }
      const contentLength = Number(response.headers.get('content-length'))
      const hasLength = Number.isFinite(contentLength) && contentLength > 0
      const chunks: Buffer[] = []
      let received = 0
      if (response.body !== null) {
        const reader = response.body.getReader()
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          const bytes = chunk.value as Uint8Array
          chunks.push(Buffer.from(bytes))
          received += bytes.byteLength
          report(hasLength ? Math.min(0.8, (0.8 * received) / contentLength) : 0.4)
        }
      } else {
        const buffer = Buffer.from(await response.arrayBuffer())
        chunks.push(buffer)
      }
      const archive = Buffer.concat(chunks)
      report(0.8)
      verifyTarball(archive, dist, name)
      rmSync(packageDir, { recursive: true, force: true })
      extractTarball(archive, packageDir)
      report(1)
      return
    } catch (error) {
      if (error instanceof Error && 'httpStatus' in error) {
        throw new Error(`agent update: HTTP ${String((error as HttpStatusError).httpStatus)} downloading ${name}@${version}`)
      }
      if (signal?.aborted) throw error
      lastError = error
      if (attempt < FETCH_ATTEMPTS - 1) await waitBeforeRetry(attempt, signal)
    }
  }
  throw networkFailure(url, lastError)
}

/** dsh agent layer update provider (`@deepseek-ai` npm release line). */
export function createDshUpdateProvider(): AgentUpdateProvider {
  return {
    info() {
      return { id: 'dsh', version: readInstalledDshVersion() ?? 'unknown' }
    },

    async check(options?: AgentUpdateCheckOptions): Promise<AgentUpdateCheck> {
      const currentVersion = readInstalledDshVersion()
      if (currentVersion === undefined || parseVersion(currentVersion) === undefined) {
        return { id: 'dsh', currentVersion: 'unknown', updatable: false, message: 'installed dsh version is unavailable' }
      }
      const packument = await fetchPackument(RELEASE_PACKAGE, options?.signal)
      const versions = Object.keys(packument.versions ?? {})
        .filter(version => parseVersion(version) !== undefined)
      const stableOnly = options?.channel === 'stable'
      const newer = versions.filter((version) => {
        if (compareVersions(version, currentVersion) <= 0) return false
        const parsed = parseVersion(version)
        return !stableOnly || parsed?.prerelease === undefined
      }).sort((left, right) => compareVersions(right, left))
      const availableVersion = newer.at(0)
      return {
        id: 'dsh',
        currentVersion,
        ...(availableVersion === undefined ? {} : { availableVersion }),
        updatable: availableVersion !== undefined,
      }
    },

    async prepare(version: string, options?: AgentUpdatePrepareOptions): Promise<AgentUpdatePreparation> {
      if (parseVersion(version) === undefined) throw new Error(`agent update: invalid dsh version ${JSON.stringify(version)}`)
      const finalDir = stagingDir(version)
      const stagedRelease = readStagedRelease(finalDir)
      if (stagedRelease !== undefined && stagedRelease.version === version && existsSync(join(finalDir, 'node_modules'))) {
        return { id: 'dsh', version, ready: true }
      }
      const installed = readInstalledDshVersion()
      const closure = installedClosure()
      if (installed === undefined || closure === undefined) {
        return { id: 'dsh', version, ready: false, message: 'installed dsh closure is unavailable' }
      }
      const family = releaseFamilyPackages(closure.scopeDir, installed)
      if (family.length === 0) return { id: 'dsh', version, ready: false, message: 'no dsh release packages were found to update' }
      const seed = [...new Set([...family, RELEASE_PACKAGE])].sort()
      const tempDir = `${finalDir}.tmp-${String(process.pid)}`
      rmSync(tempDir, { recursive: true, force: true })
      const nodeModules = join(tempDir, 'node_modules')
      mkdirSync(nodeModules, { recursive: true })
      try {
        options?.onProgress?.({ percent: 0 })
        const plan = await collectReleasePlan(seed, version, closure.nodeModulesRoot, options?.signal)
        if (plan.length === 0) throw new Error(`agent update: dsh ${version} published no matching packages`)
        const total = plan.length
        const fractions = new Array<number>(total).fill(0)
        let reported = -1
        const report = (): void => {
          const sum = fractions.reduce((acc, value) => acc + value, 0)
          const complete = fractions.every(value => value >= 1)
          const percent = complete ? 100 : Math.min(99, Math.floor((sum / total) * 100))
          if (percent === reported) return
          reported = percent
          options?.onProgress?.({ percent, done: fractions.filter(value => value >= 1).length, total })
        }
        report()
        await eachLimit(plan, CONCURRENCY, async (target, index) => {
          await stagePackage(target.name, target.version, target.dist, nodeModules, target.installPath, options?.signal, (fraction) => {
            fractions[index] = fraction
            report()
          })
          fractions[index] = 1
          report()
        })
        report()
        verifyStagedRelease(nodeModules, plan, closure.nodeModulesRoot)
        const manifest: Record<string, string> = {}
        for (const entry of [...plan].sort((left, right) => left.installPath.localeCompare(right.installPath))) {
          manifest[entry.installPath] = entry.version
        }
        const ready: StagedAgentRelease = {
          id: 'dsh',
          version,
          packages: plan.length,
          manifest,
          stagedAt: Date.now(),
        }
        writeFileSync(join(tempDir, 'ready.json'), `${JSON.stringify(ready, null, 2)}\n`)
        rmSync(finalDir, { recursive: true, force: true })
        renameSync(tempDir, finalDir)
        return { id: 'dsh', version, ready: true }
      } catch (error) {
        rmSync(tempDir, { recursive: true, force: true })
        throw error
      }
    },

    apply(version: string): Promise<AgentUpdateApplication> {
      const finalDir = stagingDir(version)
      const stagedRelease = readyMarker(finalDir) ? readStagedRelease(finalDir) : undefined
      if (stagedRelease === undefined || stagedRelease.version !== version) {
        return Promise.resolve({ id: 'dsh', version, applied: false, restartRequired: false, message: 'agent update is not prepared' })
      }
      const root = join(getLuckyDir(), 'agent-updates', 'dsh')
      mkdirSync(root, { recursive: true })
      const active = { id: 'dsh', version, path: join(finalDir, 'node_modules'), appliedAt: Date.now() }
      const tmp = join(root, 'active.json.tmp')
      writeFileSync(tmp, `${JSON.stringify(active, null, 2)}\n`)
      renameSync(tmp, join(root, 'active.json'))
      return Promise.resolve({ id: 'dsh', version, applied: true, restartRequired: true })
    },
  }
}
