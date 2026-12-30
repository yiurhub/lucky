// Self-check for the TTS Cordis service: JSON engine descriptors route to
// registered provider channels, provider discovery fills implicit engines, and
// unregistering a provider rebuilds the registry.
import { afterAll, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { TtsService } from '@lucky/tts'

const home = mkdtempSync(join(tmpdir(), 'lucky-tts-providers-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
process.env.LUCKY_LOG_STDOUT = '1'
process.env.LUCKY_LOG_LEVEL = 'silent'

vi.mock('@lucky/providers', () => ({
  getEffectiveProviders: () => ({}),
  onStoreChange: () => () => undefined,
}))

const { default: TtsServicePlugin } = await import('@lucky/tts')
const { loadConfig, writeConfig, reloadConfig } = await import('@lucky/settings/store.js')

const ctx = new Context()
const fiber = ctx.plugin(TtsServicePlugin)
await fiber
const tts = ctx.get('tts') as TtsService

afterAll(async () => {
  await fiber.dispose()
})

function audioEngine(id: string, displayName: string, text: string) {
  return {
    id,
    displayName,
    async synthesize() {
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text))
          controller.close()
        },
      })
    },
  }
}

const readText = async (stream: ReadableStream<Uint8Array>): Promise<string> =>
  new TextDecoder().decode(await new Response(stream).arrayBuffer())

const alpha = tts.register({
  id: 'alpha',
  discover: () => [{ id: 'alpha/one', provider: 'alpha', displayName: 'Discovered' }],
  createEngine: spec => audioEngine(spec.id, spec.displayName ?? 'Alpha', `alpha:${spec.id}`),
})

const beta = tts.register({
  id: 'beta',
  createEngine: spec => audioEngine(spec.id, spec.displayName ?? 'Beta', `beta:${spec.id}`),
})

const config = loadConfig()
config.defaults.tts.engines = {
  custom: { provider: 'beta', displayName: 'Custom', options: { tone: 'warm' } },
  'alpha/one': { provider: 'alpha', displayName: 'Explicit' },
  orphans: { provider: 'missing' },
}
writeConfig(config)
reloadConfig()
tts.rebuild()

void test('JSON descriptors override discovered engines and unknown providers are skipped', () => {
  const rows = tts.listEngines()
  assert.deepEqual(rows.map(r => r.id), ['alpha/one', 'custom'])
  assert.equal(rows[0]?.displayName, 'Explicit')
  assert.equal(rows[1]?.displayName, 'Custom')
})

void test('duplicate provider ids fail without replacing the first registration', () => {
  assert.throws(() => tts.register({
    id: 'alpha',
    createEngine: spec => audioEngine(spec.id, 'Other', 'other'),
  }), /TTS provider already registered: alpha/u)
})

void test('synthesis routes each engine to its provider channel', async () => {
  assert.equal(await readText(await tts.synthesize('alpha/one', { text: 'hi', voice: 'v' })), 'alpha:alpha/one')
  assert.equal(await readText(await tts.synthesize('custom', { text: 'hi', voice: 'v' })), 'beta:custom')
})

void test('unregistering a provider rebuilds engines', async () => {
  beta()
  assert.deepEqual(tts.listEngines().map(r => r.id), ['alpha/one'])
  await assert.rejects(() => tts.synthesize('custom', { text: 'hi', voice: 'v' }), /Unknown TTS engine: custom/u)
  alpha()
  assert.deepEqual(tts.listEngines().map(r => r.id), [])
})
