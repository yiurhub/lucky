/** dsh agent layer update provider: checks the dsh npm release line and stages
 *  the newer `@deepseek-ai` package family into a user-owned overlay that the
 *  backend's module-resolution hook loads ahead of the bundled closure. */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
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
}

interface Packument {
  versions?: Record<string, VersionManifest | undefined>
}

interface ReleaseTarget {
  readonly name: string
  readonly dist: DistInfo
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

function readyMarker(dir: string): boolean {
  return existsSync(join(dir, 'ready.json')) && existsSync(join(dir, 'node_modules'))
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

/** Walk the target release's @deepseek-ai dependency graph wave by wave so a
 *  new release may add packages that did not exist in the installed family. */
async function collectReleaseTargets(
  seed: readonly string[],
  version: string,
  signal?: AbortSignal,
): Promise<ReleaseTarget[]> {
  const visited = new Set<string>(seed)
  let wave = [...seed]
  const targets: ReleaseTarget[] = []
  while (wave.length > 0) {
    const discovered: Array<{ name: string; dist: DistInfo; dependencies: string[] }> = []
    await eachLimit(wave, CONCURRENCY, async (name) => {
      const packument = await fetchPackument(name, signal)
      const manifest = packument.versions?.[version]
      const dist = manifest?.dist
      if (manifest === undefined || typeof dist?.tarball !== 'string') return
      const dependencies = Object.keys(manifest.dependencies ?? {}).filter(dependency => dependency.startsWith('@deepseek-ai/'))
      discovered.push({ name, dist, dependencies })
    })
    const next: string[] = []
    for (const item of discovered.sort((left, right) => left.name.localeCompare(right.name))) {
      targets.push({ name: item.name, dist: item.dist })
      for (const dependency of item.dependencies) {
        if (visited.has(dependency)) continue
        visited.add(dependency)
        next.push(dependency)
      }
    }
    wave = next
  }
  return targets
}

async function stagePackage(
  name: string,
  version: string,
  dist: DistInfo,
  destination: string,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  if (typeof dist.tarball !== 'string') throw new Error(`agent update: ${name}@${version} has no tarball`)
  const url = dist.tarball
  const packageDir = join(destination, ...name.split('/'))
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
      if (readyMarker(finalDir)) return { id: 'dsh', version, ready: true }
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
        const targets = await collectReleaseTargets(seed, version, options?.signal)
        if (targets.length === 0) throw new Error(`agent update: dsh ${version} published no matching packages`)
        const total = targets.length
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
        await eachLimit(targets, CONCURRENCY, async (target, index) => {
          await stagePackage(target.name, version, target.dist, nodeModules, options?.signal, (fraction) => {
            fractions[index] = fraction
            report()
          })
          fractions[index] = 1
          report()
        })
        report()
        const staged = targets.length
        writeFileSync(join(tempDir, 'ready.json'), `${JSON.stringify({ id: 'dsh', version, packages: staged, stagedAt: Date.now() }, null, 2)}\n`)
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
      if (!readyMarker(finalDir)) {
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
