// Self-check for the TTS service voice registry: plugin-registered built-ins,
// user config stores and persona precedence.
import { afterAll, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { TtsService } from '@lucky/tts'

const home = mkdtempSync(join(tmpdir(), 'lucky-voices-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
vi.mock('@lucky/providers', () => ({
  getEffectiveProviders: () => ({}),
  onStoreChange: () => () => undefined,
}))

const { default: TtsServicePlugin, providerFromEngine } = await import('@lucky/tts')
const ctx = new Context()
const fiber = ctx.plugin(TtsServicePlugin)
await fiber
const tts = ctx.get('tts') as TtsService

afterAll(async () => {
  await fiber.dispose()
})

tts.registerVoices('edge', [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓' },
  { id: 'zh-CN-YunxiNeural', name: '云希' },
])

void test('an engine id reports its provider, and `edge` reports itself', () => {
  assert.equal(providerFromEngine('acme/speech-hd'), 'acme')
  assert.equal(providerFromEngine('edge'), 'edge')
})

void test('a provider with no list of its own answers with its registered table only', () => {
  assert.deepEqual(tts.voicesFor('edge').map(v => v.id), ['zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural'])
  assert.deepEqual(tts.voicesFor('no-such-provider-xyz'), [])
})

void test('the whole registry answers a provider with no provider-store row', () => {
  assert.deepEqual(Object.keys(tts.voicesAll()), ['edge'])
})

void test('a persona voice outranks the engine, and an engine nobody knows resolves to nothing', () => {
  assert.equal(tts.voiceFor('edge', 'zh-CN-XiaoxiaoNeural'), 'zh-CN-XiaoxiaoNeural')
  assert.equal(tts.voiceFor('edge'), 'zh-CN-XiaoxiaoNeural')
  assert.equal(tts.voiceFor('no-such-provider-xyz'), '')
})

void test('duplicate voice tables fail without replacing the first registration', () => {
  assert.throws(() => tts.registerVoices('edge', [{ id: 'other', name: 'Other' }]), /TTS voices already registered: edge/u)
})
