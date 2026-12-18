// Self-check for the dsh agent update provider's release comparison and
// registration discovery. Run from apps/server: `pnpm selfcheck`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { createDshUpdateProvider, compareVersions } = await import('./updates.js')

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
