// The client plugin graph's revision identity: dsh's metadata hash and the
// revisioned URLs the browser hot-reload driver reconciles against.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { artifactRevision, bundleUrl, clientPluginGraph, listPlugins } from '@lucky/plugin-manager'

void test('artifact revision is dsh metadata hash: stable for one stat, moves with any field', () => {
  const base = { mtimeMs: 1, ctimeMs: 2, size: 3 }
  const rev = artifactRevision(base)
  assert.match(rev, /^[0-9a-f]{12}$/u)
  assert.equal(artifactRevision({ ...base }), rev)
  assert.notEqual(artifactRevision({ ...base, mtimeMs: 2 }), rev)
  assert.notEqual(artifactRevision({ ...base, ctimeMs: 3 }), rev)
  assert.notEqual(artifactRevision({ ...base, size: 4 }), rev)
})

void test('client plugin graph carries revisioned URLs and moves when the bundle is rebuilt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lucky-profile-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const profile = join(home, 'profiles', 'web')
    const plugin = join(profile, 'plugins', 'lucky-hello')
    mkdirSync(plugin, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      dependencies: { 'lucky-hello': 'link:./plugins/lucky-hello' },
      dsh: { profile: { bundles: [] } },
    }))
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name: 'lucky-hello',
      version: '1.0.0',
      lucky: { client: { platform: 'web' } },
      exports: { './client': './client.js' },
    }))
    const file = join(plugin, 'client.js')
    writeFileSync(file, 'window.__ModuleLoader__.load({ id: "lucky-hello", factory: () => ({ apply() {} }) })')

    const first = clientPluginGraph()
    assert.equal(first.plugins.length, 1)
    const row = first.plugins[0]
    assert.equal(row?.id, 'lucky-hello')
    assert.equal(row?.rev, listPlugins()[0]?.clientRev)
    assert.equal(row?.url, bundleUrl('lucky-hello', row?.rev))
    assert.match(row?.url ?? '', /\?rev=[0-9a-f]{12}$/u)
    assert.equal(first.rev.length, 12)

    await new Promise(r => setTimeout(r, 20))
    writeFileSync(file, `${
      'window.__ModuleLoader__.load({ id: "lucky-hello", factory: () => ({ apply() {} }) })'
    }\n// rebuilt\n`)
    const second = clientPluginGraph()
    assert.notEqual(second.plugins[0]?.rev, row?.rev)
    assert.notEqual(second.rev, first.rev)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})
