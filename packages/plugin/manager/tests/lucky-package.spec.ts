// Lucky-plugin recognition at install time: manifests (local dirs and npm
// versions) must declare a lucky plugin face, never a plain dsh bundle.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test, vi } from 'vitest'
import { isLuckyPluginDir, isLuckyPluginManifest, isLuckyRegistryPlugin, readBuiltinReadme } from '@lucky/plugin-manager'

afterEach(() => {
  vi.unstubAllGlobals()
})

void test('manifest recognition accepts lucky fields or the lucky-agent keyword only', () => {
  assert.equal(isLuckyPluginManifest({ name: 'a', lucky: { client: { platform: 'web' } } }), true)
  assert.equal(isLuckyPluginManifest({ name: 'b', lucky: {} }), true)
  assert.equal(isLuckyPluginManifest({ name: 'c', keywords: ['theme', 'lucky-agent'] }), true)
  assert.equal(isLuckyPluginManifest({ name: '@deepseek-ai/dsh-some-bundle', dsh: { bundle: { patch: './p.yml' } } }), false)
  assert.equal(isLuckyPluginManifest({ name: 'd', keywords: ['dsh-plugin'] }), false)
  assert.equal(isLuckyPluginManifest(null), false)
  assert.equal(isLuckyPluginManifest([]), false)
})

void test('directory recognition reads the package manifest at the directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'lucky-plugin-dir-'))
  try {
    const luckyDir = join(root, 'lucky')
    const plainDir = join(root, 'plain')
    mkdirSync(luckyDir, { recursive: true })
    mkdirSync(plainDir, { recursive: true })
    writeFileSync(join(luckyDir, 'package.json'), JSON.stringify({ name: 'lucky-demo', keywords: ['lucky-agent'] }))
    writeFileSync(join(plainDir, 'package.json'), JSON.stringify({ name: 'dsh-demo', dsh: { bundle: { patch: './p.yml' } } }))
    assert.equal(isLuckyPluginDir(luckyDir), true)
    assert.equal(isLuckyPluginDir(plainDir), false)
    assert.equal(isLuckyPluginDir(join(root, 'missing')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('registry recognition reads the version manifest from the answering registry', async () => {
  const calls: string[] = []
  const fetchMock = vi.fn(async (input: string | URL) => {
    calls.push(String(input))
    const url = String(input)
    if (url.includes('not-lucky')) return new Response(JSON.stringify({ name: 'not-lucky', keywords: ['dsh-plugin'] }), { status: 200 })
    if (url.includes('missing')) return new Response('', { status: 404 })
    return new Response(JSON.stringify({ name: '@acme/lucky-plugin', keywords: ['lucky-agent'] }), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)

  assert.equal(await isLuckyRegistryPlugin('@acme/lucky-plugin', '1.2.3', 'https://registry.npmmirror.com/'), true)
  assert.equal(calls[0], 'https://registry.npmmirror.com/@acme%2Flucky-plugin/1.2.3')

  assert.equal(await isLuckyRegistryPlugin('not-lucky', '1.0.0', null), false)
  assert.equal(calls[1], 'https://registry.npmjs.org/not-lucky/1.0.0')

  await assert.rejects(() => isLuckyRegistryPlugin('missing', '1.0.0', null), /HTTP 404/u)
})

void test('built-in README reader returns localized markdown without front matter', () => {
  const zh = readBuiltinReadme('@lucky/cc-switch', 'zh-CN')
  assert.ok(zh !== undefined)
  assert.equal(zh.path, 'README.zh.md')
  assert.ok(zh.markdown.trim().length > 0)
  assert.ok(!zh.markdown.startsWith('---'))
  const en = readBuiltinReadme('@lucky/cc-switch', 'en-US')
  assert.ok(en !== undefined)
  assert.equal(en.path, 'README.md')
  assert.equal(readBuiltinReadme('@lucky/not-a-package', 'en'), undefined)
})
