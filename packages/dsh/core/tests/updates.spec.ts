// Self-check for the dsh agent update provider's release comparison and
// registration discovery.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
const { createDshUpdateProvider, compareVersions, extractTarball } = await import('@lucky/dsh-core/updates.js')

void test('release ordering follows semver precedence including prereleases', () => {
  assert.ok(compareVersions('0.3.0-rc.3', '0.3.0-rc.2') > 0)
  assert.ok(compareVersions('0.3.0-rc.10', '0.3.0-rc.2') > 0)
  assert.ok(compareVersions('0.3.0', '0.3.0-rc.3') > 0)
  assert.ok(compareVersions('0.3.0-rc.2', '0.3.0-rc.2') === 0)
  assert.ok(compareVersions('0.2.9', '0.3.0-rc.1') < 0)
})

void test('check selects the newest newer release for the channel', async () => {
  const original = globalThis.fetch
  const packument = {
    versions: {
      '0.3.0-rc.1': { dist: { tarball: 'https://example.invalid/a.tgz' } },
      '0.3.0-rc.2': { dist: { tarball: 'https://example.invalid/b.tgz' } },
      '0.3.0-rc.3': { dist: { tarball: 'https://example.invalid/c.tgz' } },
      '0.4.0': { dist: { tarball: 'https://example.invalid/d.tgz' } },
    },
  }
  globalThis.fetch = async () => new Response(JSON.stringify(packument), { status: 200 })
  try {
    const provider = createDshUpdateProvider()
    const current = provider.info().version
    assert.match(current, /^\d+\.\d+\.\d+/u)
    const nightly = await provider.check({ channel: 'nightly' })
    assert.equal(nightly.currentVersion, current)
    assert.equal(nightly.availableVersion, '0.4.0')
    const stable = await provider.check({ channel: 'stable' })
    assert.equal(stable.availableVersion, '0.4.0')
  } finally {
    globalThis.fetch = original
  }
})

void test('stable channel ignores newer prereleases', async () => {
  const original = globalThis.fetch
  const installed = createDshUpdateProvider().info().version
  const versions: Record<string, unknown> = {
    [installed]: { dist: { tarball: 'https://example.invalid/current.tgz' } },
    '99.0.0-rc.1': { dist: { tarball: 'https://example.invalid/next.tgz' } },
  }
  globalThis.fetch = async () => new Response(JSON.stringify({ versions }), { status: 200 })
  try {
    const provider = createDshUpdateProvider()
    const stable = await provider.check({ channel: 'stable' })
    assert.equal(stable.availableVersion, undefined)
    const nightly = await provider.check({ channel: 'nightly' })
    assert.equal(nightly.availableVersion, '99.0.0-rc.1')
  } finally {
    globalThis.fetch = original
  }
})


function tarGz(entries: readonly { name: string; content: string }[]): Buffer {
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

void test('extractTarball extracts package files and rejects path traversal', () => {
  const root = mkdtempSync(join(tmpdir(), 'lucky-agent-update-'))
  const destination = join(root, 'dest')
  try {
    extractTarball(tarGz([{ name: 'package/dist/index.js', content: 'export const ok = true\n' }]), destination)
    assert.equal(readFileSync(join(destination, 'dist', 'index.js'), 'utf8'), 'export const ok = true\n')
    assert.throws(
      () => { extractTarball(tarGz([{ name: 'package/../../escape.txt', content: 'x' }]), destination) },
      /archive path escapes staging/u,
    )
    assert.equal(existsSync(join(root, 'escape.txt')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
