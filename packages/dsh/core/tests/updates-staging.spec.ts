// Isolated self-check for dsh agent update staging: target dependency
// discovery, tarball extraction into a temporary home, and activation.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const state = vi.hoisted(() => ({ home: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => state.home }
})

const { createDshUpdateProvider } = await import('@lucky/dsh-core/updates.js')

function tarGzFile(name: string, content: string): Buffer {
  const data = Buffer.from(content)
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header[156] = '0'.charCodeAt(0)
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
  return gzipSync(Buffer.concat([header, data, padding, Buffer.alloc(1024)]))
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('dsh agent update staging', () => {
  it('walks target @deepseek-ai dependencies, stages packages, and activates the overlay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lucky-agent-staging-'))
    roots.push(root)
    state.home = root
    const archive = tarGzFile('package/index.js', 'export const staged = true\n')
    const requested: string[] = []
    const progress: Array<{ percent: number; done?: number; total?: number }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://mock.invalid/')) {
        return new Response(new Uint8Array(archive), {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        })
      }
      const name = decodeURIComponent(url.slice('https://registry.npmjs.org/'.length))
      requested.push(name)
      if (name === '@deepseek-ai/cordis') {
        return new Response(JSON.stringify({
          versions: { '4.3.0': { dist: { tarball: 'https://mock.invalid/cordis.tgz' } } },
        }), { status: 200 })
      }
      let manifest: { dist: { tarball: string }; dependencies?: Record<string, string> }
      if (name === '@deepseek-ai/dsh') {
        manifest = {
          dist: { tarball: `https://mock.invalid/${name}.tgz` },
          dependencies: {
            '@deepseek-ai/new-runtime-pkg': '99.0.0',
            '@deepseek-ai/cordis': '~4.3.0',
          },
        }
      } else {
        manifest = { dist: { tarball: `https://mock.invalid/${name}.tgz` } }
      }
      return new Response(JSON.stringify({ versions: { '99.0.0': manifest } }), { status: 200 })
    }
    try {
      const provider = createDshUpdateProvider()
      const prepared = await provider.prepare('99.0.0', { onProgress: (snapshot) => { progress.push(snapshot) } })
      expect(prepared).toMatchObject({ id: 'dsh', version: '99.0.0', ready: true })
      const stagingRoot = join(root, '.lucky', 'agent-updates', 'dsh', '99.0.0')
      const ready = JSON.parse(readFileSync(join(stagingRoot, 'ready.json'), 'utf8')) as { packages: number }
      expect(existsSync(join(stagingRoot, 'node_modules', '@deepseek-ai', 'dsh-base', 'index.js'))).toBe(true)
      expect(existsSync(join(stagingRoot, 'node_modules', '@deepseek-ai', 'new-runtime-pkg', 'index.js'))).toBe(true)
      expect(existsSync(join(stagingRoot, 'node_modules', '@deepseek-ai', 'cordis'))).toBe(false)
      expect(ready.packages).toBeGreaterThan(1)
      expect(requested).toContain('@deepseek-ai/new-runtime-pkg')
      expect(requested).toContain('@deepseek-ai/cordis')
      // Progress is monotonic, reports work while packages are staged, and
      // finishes at 100% with the package total.
      expect(progress.length).toBeGreaterThan(2)
      expect(progress.every((entry, index) => index === 0 || entry.percent >= (progress[index - 1]?.percent ?? 0))).toBe(true)
      expect(progress.some(entry => entry.percent > 0 && entry.percent < 100)).toBe(true)
      expect(progress.at(-1)).toMatchObject({ percent: 100, done: ready.packages, total: ready.packages })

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
      globalThis.fetch = originalFetch
    }
  })

  it('retries a transient registry connect failure before giving up', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lucky-agent-staging-retry-'))
    roots.push(root)
    state.home = root
    const archive = tarGzFile('package/index.js', 'export const retried = true\n')
    let failedOnce = false
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://mock.invalid/')) {
        if (!failedOnce) {
          failedOnce = true
          throw new TypeError('fetch failed')
        }
        return new Response(new Uint8Array(archive), {
          status: 200,
          headers: { 'content-length': String(archive.length) },
        })
      }
      const name = decodeURIComponent(url.slice('https://registry.npmjs.org/'.length))
      const manifest = { dist: { tarball: `https://mock.invalid/${name}.tgz` } }
      return new Response(JSON.stringify({ versions: { '99.0.0': manifest } }), { status: 200 })
    }
    try {
      const provider = createDshUpdateProvider()
      const prepared = await provider.prepare('99.0.0')
      expect(prepared).toMatchObject({ id: 'dsh', version: '99.0.0', ready: true })
      expect(failedOnce).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('removes the temporary staging tree when a package download fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lucky-agent-staging-fail-'))
    roots.push(root)
    state.home = root
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://mock.invalid/')) {
        return new Response('nope', { status: 500 })
      }
      const name = decodeURIComponent(url.slice('https://registry.npmjs.org/'.length))
      const manifest = { dist: { tarball: `https://mock.invalid/${name}.tgz` } }
      return new Response(JSON.stringify({ versions: { '99.0.0': manifest } }), { status: 200 })
    }
    try {
      const provider = createDshUpdateProvider()
      await expect(provider.prepare('99.0.0')).rejects.toThrow(/HTTP 500/u)
      const stagingRoot = join(root, '.lucky', 'agent-updates', 'dsh')
      expect(existsSync(join(stagingRoot, '99.0.0'))).toBe(false)
      expect(existsSync(join(stagingRoot, `99.0.0.tmp-${process.pid}`))).toBe(false)
      expect(await provider.apply('99.0.0')).toMatchObject({ applied: false })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
