// Isolated self-check for dsh agent update staging: target dependency closure
// resolution (semver ranges, bundled-closure reuse, platform optionals),
// tarball extraction into a temporary home, ready-manifest validation and
// activation.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const state = vi.hoisted(() => ({ home: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => state.home }
})

const { createDshUpdateProvider, readStagedRelease } = await import('@lucky/dsh-core/updates.js')

function tarGzEntries(entries: readonly { name: string; content: string }[]): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = Buffer.from(entry.content)
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 100, 'utf8')
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header[156] = '0'.charCodeAt(0)
    const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
    chunks.push(header, data, padding)
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

interface MockPackage {
  readonly version: string
  readonly dependencies?: Record<string, string>
  readonly peerDependencies?: Record<string, string>
  readonly peerDependenciesMeta?: Record<string, { optional?: boolean }>
  readonly optionalDependencies?: Record<string, string>
  /** package.json written into the tarball; defaults to the registry fields. */
  readonly diskManifest?: Record<string, unknown>
}

const REGISTRIES = ['https://registry.npmjs.org/', 'https://registry.npmmirror.com/'] as const
const TARBALL = 'https://mock.invalid/'

/** The package name of a packument request URL, whichever registry the
 *  running environment configured (.npmrc / npm_config_registry). */
function packumentName(url: string): string | undefined {
  const prefix = REGISTRIES.find(candidate => url.startsWith(candidate))
  return prefix === undefined ? undefined : decodeURIComponent(url.slice(prefix.length))
}

/** One fake registry: package name → published versions. */
function mockRegistry(packages: Record<string, Record<string, MockPackage>>) {
  const requested: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith(TARBALL)) {
      // tarball URL: <prefix><encoded name>@<version>.tgz
      const id = url.slice(TARBALL.length).replace(/\.tgz$/u, '')
      const at = id.lastIndexOf('@')
      const name = decodeURIComponent(id.slice(0, at))
      const version = id.slice(at + 1)
      const pkg = packages[name]?.[version]
      if (pkg === undefined) return new Response('missing', { status: 404 })
      const manifest = pkg.diskManifest ?? {
        name,
        version,
        ...(pkg.dependencies === undefined ? {} : { dependencies: pkg.dependencies }),
        ...(pkg.peerDependencies === undefined ? {} : { peerDependencies: pkg.peerDependencies }),
        ...(pkg.peerDependenciesMeta === undefined ? {} : { peerDependenciesMeta: pkg.peerDependenciesMeta }),
        ...(pkg.optionalDependencies === undefined ? {} : { optionalDependencies: pkg.optionalDependencies }),
      }
      const archive = tarGzEntries([
        { name: 'package/package.json', content: JSON.stringify(manifest) },
        { name: 'package/index.js', content: 'export const staged = true\n' },
      ])
      return new Response(new Uint8Array(archive), {
        status: 200,
        headers: { 'content-length': String(archive.length) },
      })
    }
    const name = packumentName(url)
    if (name === undefined) return new Response('unexpected url', { status: 404 })
    requested.push(name)
    const published = packages[name] ?? {}
    const versions: Record<string, unknown> = {}
    for (const [version, entry] of Object.entries(published)) {
      versions[version] = {
        dist: { tarball: `${TARBALL}${encodeURIComponent(name)}@${version}.tgz` },
        ...(entry.dependencies === undefined ? {} : { dependencies: entry.dependencies }),
        ...(entry.peerDependencies === undefined ? {} : { peerDependencies: entry.peerDependencies }),
        ...(entry.peerDependenciesMeta === undefined ? {} : { peerDependenciesMeta: entry.peerDependenciesMeta }),
        ...(entry.optionalDependencies === undefined ? {} : { optionalDependencies: entry.optionalDependencies }),
      }
    }
    return new Response(JSON.stringify({ versions }), { status: 200 })
  }
  return { requested, restore: () => { globalThis.fetch = original } }
}

function mockFailure(status: number) {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response('nope', { status })
  return { restore: () => { globalThis.fetch = original } }
}

const roots: string[] = []

function freshHome(): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-agent-staging-'))
  roots.push(root)
  state.home = root
  return root
}

afterEach(() => {
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('dsh agent update staging', () => {
  it('resolves the release closure by semver range and stages every unsatisfied package', async () => {
    const root = freshHome()
    const hostPlatform = process.platform
    const hostArch = process.arch
    const otherPlatform = hostPlatform === 'win32' ? 'linux' : 'win32'
    const hostOptional = `native-${hostPlatform}-${hostArch}`
    const otherOptional = `native-${otherPlatform}-${hostArch}`
    const registry = mockRegistry({
      '@deepseek-ai/dsh': {
        // 99.0.0 depends on a bumped cordis line (the bundled 4.3.0 does NOT
        // satisfy it), a new release package, a missing third-party package,
        // a third-party package the bundled closure already satisfies, and
        // platform-specific optionals.
        '99.0.0': {
          version: '99.0.0',
          dependencies: {
            '@deepseek-ai/dsh-base': '99.0.0',
            '@deepseek-ai/cordis': '~4.3.1-alpha.1',
            '@deepseek-ai/new-runtime-pkg': '99.0.0',
            'new-third-party': '^1.0.0',
            semver: '^7.0.0',
          },
          optionalDependencies: {
            [hostOptional]: '1.0.0',
            [otherOptional]: '1.0.0',
          },
        },
      },
      '@deepseek-ai/dsh-base': {
        '99.0.0': {
          version: '99.0.0',
          peerDependencies: { '@deepseek-ai/cordis': '~4.3.1-alpha.1' },
        },
      },
      '@deepseek-ai/cordis': {
        '4.3.0': { version: '4.3.0' },
        '4.3.1-alpha.1': { version: '4.3.1-alpha.1' },
        '4.3.1-alpha.2': { version: '4.3.1-alpha.2' },
      },
      '@deepseek-ai/new-runtime-pkg': { '99.0.0': { version: '99.0.0' } },
      'new-third-party': { '1.2.0': { version: '1.2.0' } },
      [hostOptional]: { '1.0.0': { version: '1.0.0' } },
      [otherOptional]: { '1.0.0': { version: '1.0.0' } },
    })
    try {
      const provider = createDshUpdateProvider()
      const progress: Array<{ percent: number; done?: number; total?: number }> = []
      const prepared = await provider.prepare('99.0.0', { onProgress: (snapshot) => { progress.push(snapshot) } })
      expect(prepared).toMatchObject({ id: 'dsh', version: '99.0.0', ready: true })
      const stagingRoot = join(root, '.lucky', 'agent-updates', 'dsh', '99.0.0')
      const ready = readStagedRelease(stagingRoot)
      expect(ready).toBeDefined()
      expect(ready?.manifest).toMatchObject({
        '@deepseek-ai/dsh': '99.0.0',
        '@deepseek-ai/dsh-base': '99.0.0',
        '@deepseek-ai/new-runtime-pkg': '99.0.0',
        '@deepseek-ai/cordis': '4.3.1-alpha.2',
        'new-third-party': '1.2.0',
        [hostOptional]: '1.0.0',
      })
      // Bundled-closure-satisfied dependencies are not downloaded or staged.
      expect(ready?.manifest.semver).toBeUndefined()
      expect(existsSync(join(stagingRoot, 'node_modules', 'semver'))).toBe(false)
      expect(registry.requested).not.toContain('semver')
      // Platform optionals for other hosts are skipped and never fetched.
      expect(ready?.manifest[otherOptional]).toBeUndefined()
      expect(registry.requested).not.toContain(otherOptional)
      // Every staged package carries both its manifest and entry file.
      expect(existsSync(join(stagingRoot, 'node_modules', '@deepseek-ai', 'cordis', 'index.js'))).toBe(true)
      expect(ready?.packages).toBe(Object.keys(ready?.manifest ?? {}).length)
      // Progress is monotonic, reports work while packages are staged, and
      // finishes at 100% with the package total.
      expect(progress.length).toBeGreaterThan(2)
      expect(progress.every((entry, index) => index === 0 || entry.percent >= (progress[index - 1]?.percent ?? 0))).toBe(true)
      expect(progress.some(entry => entry.percent > 0 && entry.percent < 100)).toBe(true)
      expect(progress.at(-1)).toMatchObject({ percent: 100, done: ready?.packages, total: ready?.packages })

      const applied = await provider.apply('99.0.0')
      expect(applied).toMatchObject({ id: 'dsh', version: '99.0.0', applied: true, restartRequired: true })
      const active = JSON.parse(readFileSync(join(root, '.lucky', 'agent-updates', 'dsh', 'active.json'), 'utf8')) as {
        version: string
        path: string
      }
      expect(active.version).toBe('99.0.0')
      expect(active.path).toBe(join(stagingRoot, 'node_modules'))

      const missing = await provider.apply('88.0.0')
      expect(missing).toMatchObject({ applied: false, restartRequired: false })
    } finally {
      registry.restore()
    }
  })

  it('restages a legacy staging directory whose ready record has no manifest', async () => {
    const root = freshHome()
    const legacy = join(root, '.lucky', 'agent-updates', 'dsh', '99.0.0')
    mkdirSync(join(legacy, 'node_modules'), { recursive: true })
    writeFileSync(join(legacy, 'ready.json'), JSON.stringify({ id: 'dsh', version: '99.0.0', packages: 3, stagedAt: 1 }))
    const registry = mockRegistry({
      '@deepseek-ai/dsh': { '99.0.0': { version: '99.0.0' } },
    })
    try {
      const provider = createDshUpdateProvider()
      // A manifest-less legacy tree is never applied.
      expect(await provider.apply('99.0.0')).toMatchObject({ applied: false })
      const prepared = await provider.prepare('99.0.0')
      expect(prepared).toMatchObject({ ready: true })
      expect(readStagedRelease(legacy)?.manifest).toEqual({ '@deepseek-ai/dsh': '99.0.0' })
      expect(await provider.apply('99.0.0')).toMatchObject({ applied: true })
    } finally {
      registry.restore()
    }
  })

  it('refuses to mark ready a staged tree whose dependencies are not satisfied', async () => {
    const root = freshHome()
    const registry = mockRegistry({
      '@deepseek-ai/dsh': {
        '99.0.0': {
          version: '99.0.0',
          // The registry metadata hides the dependency; the tarball's own
          // package.json declares it, so verification must fail loud.
          diskManifest: { name: '@deepseek-ai/dsh', version: '99.0.0', dependencies: { 'ghost-lib': '^1.0.0' } },
        },
      },
    })
    try {
      const provider = createDshUpdateProvider()
      await expect(provider.prepare('99.0.0')).rejects.toThrow(/ghost-lib/u)
      const stagingRoot = join(root, '.lucky', 'agent-updates', 'dsh')
      expect(existsSync(join(stagingRoot, '99.0.0'))).toBe(false)
      expect(existsSync(join(stagingRoot, `99.0.0.tmp-${process.pid}`))).toBe(false)
      expect(await provider.apply('99.0.0')).toMatchObject({ applied: false })
    } finally {
      registry.restore()
    }
  })

  it('retries a transient registry connect failure before giving up', async () => {
    const root = freshHome()
    let failedOnce = false
    const original = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!failedOnce) {
        failedOnce = true
        throw new TypeError('fetch failed')
      }
      if (url.startsWith(TARBALL)) {
        const archive = tarGzEntries([{ name: 'package/package.json', content: '{"name":"@deepseek-ai/dsh","version":"99.0.0"}' }])
        return new Response(new Uint8Array(archive), {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        })
      }
      const name = packumentName(url)
      if (name === undefined) {
        // Tarball or unexpected host: serve the tiny dsh tarball for any
        // tarball URL the retry test triggers.
        const archive = tarGzEntries([{ name: 'package/package.json', content: '{"name":"@deepseek-ai/dsh","version":"99.0.0"}' }])
        return new Response(new Uint8Array(archive), {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        })
      }
      const versions = name === '@deepseek-ai/dsh'
        ? { '99.0.0': { dist: { tarball: `${TARBALL}${encodeURIComponent(name)}@99.0.0.tgz` } } }
        : {}
      return new Response(JSON.stringify({ versions }), { status: 200 })
    }
    try {
      const provider = createDshUpdateProvider()
      const prepared = await provider.prepare('99.0.0')
      expect(prepared).toMatchObject({ id: 'dsh', version: '99.0.0', ready: true })
      expect(failedOnce).toBe(true)
    } finally {
      globalThis.fetch = original
    }
  })

  it('removes the temporary staging tree when a package download fails', async () => {
    const root = freshHome()
    const fail = mockFailure(500)
    try {
      const provider = createDshUpdateProvider()
      await expect(provider.prepare('99.0.0')).rejects.toThrow(/HTTP 500/u)
      const stagingRoot = join(root, '.lucky', 'agent-updates', 'dsh')
      expect(existsSync(join(stagingRoot, '99.0.0'))).toBe(false)
      expect(existsSync(join(stagingRoot, `99.0.0.tmp-${process.pid}`))).toBe(false)
      expect(await provider.apply('99.0.0')).toMatchObject({ applied: false })
    } finally {
      fail.restore()
    }
  })
})
