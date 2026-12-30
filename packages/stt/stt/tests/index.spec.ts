// Self-check for the STT Cordis service: calls route to the registered
// provider selected by model id or defaults.stt, and session calls reach the
// active provider.
import { afterAll, test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SttService } from '@lucky/stt'

const home = mkdtempSync(join(tmpdir(), 'lucky-stt-seam-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
process.env.LUCKY_LOG_STDOUT = '1'
process.env.LUCKY_LOG_LEVEL = 'silent'

const { default: SttServicePlugin } = await import('@lucky/stt')
const { loadConfig, writeConfig, reloadConfig } = await import('@lucky/settings/store.js')

const ctx = new Context()
const fiber = ctx.plugin(SttServicePlugin)
await fiber
const stt = ctx.get('stt') as SttService

afterAll(async () => {
  await fiber.dispose()
})

const calls: string[] = []
const sink = (): void => undefined

const alpha = stt.register({
  id: 'alpha',
  modelIds: () => ['a1'],
  listModels: () => [
    { id: 'a1', label: 'a', displayLabel: 'Alpha', sizeBytes: 10, downloaded: true, default: true },
  ],
  downloadModel: async (_sink, id) => { calls.push(`alpha:download:${id}`) },
  removeModel: async (id) => { calls.push(`alpha:remove:${id}`) },
  pauseDownload: (id) => { calls.push(`alpha:pause:${id}`); return true },
  cancelDownload: async (id) => { calls.push(`alpha:cancel:${id}`); return true },
  start: async (_sink, opts) => { calls.push(`alpha:start:${opts.modelId ?? ''}`) },
  feed: () => { calls.push('alpha:feed') },
  stop: () => { calls.push('alpha:stop') },
  transcribe: async (_pcm, opts) => { calls.push(`alpha:transcribe:${opts?.modelId ?? ''}`); return 'alpha-text' },
})

const beta = stt.register({
  id: 'beta',
  modelIds: () => ['b1'],
  listModels: () => [
    { id: 'b1', label: 'b', displayLabel: 'Beta', sizeBytes: 20, downloaded: false },
  ],
  start: async (_sink, opts) => { calls.push(`beta:start:${opts.modelId ?? ''}`) },
  feed: () => { calls.push('beta:feed') },
  stop: () => { calls.push('beta:stop') },
  transcribe: async () => { calls.push('beta:transcribe'); return 'beta-text' },
})

void test('duplicate provider ids fail without replacing the first registration', () => {
  assert.throws(() => stt.register({
    id: 'alpha',
    modelIds: () => [],
    listModels: () => [],
    start: async () => undefined,
    feed: () => undefined,
    stop: () => undefined,
    transcribe: async () => '',
  }), /STT provider already registered: alpha/u)
})

void test('model rows aggregate from every registered provider', async () => {
  const rows = await stt.listVoiceModels()
  assert.deepEqual(rows.map(r => r.id), ['a1', 'b1'])
  assert.equal(rows[0]?.default, true)
})

void test('an explicit model id routes to the provider that serves it', async () => {
  assert.equal(await stt.transcribePcm(Buffer.alloc(0), { modelId: 'b1' }), 'beta-text')
  assert.equal(await stt.transcribePcm(Buffer.alloc(0), { modelId: 'a1' }), 'alpha-text')
})

void test('defaults.stt selects the provider and model when no caller names one', async () => {
  const config = loadConfig()
  config.defaults.stt = { provider: 'beta' }
  writeConfig(config)
  reloadConfig()
  assert.equal(await stt.transcribePcm(Buffer.alloc(0)), 'beta-text')
})

void test('model management routes by model id', async () => {
  await stt.downloadVoiceModel(sink, 'a1')
  assert.equal(stt.pauseVoiceDownload('a1'), true)
  assert.equal(await stt.cancelVoiceDownload('a1'), true)
  await stt.removeVoiceModel('a1')
  assert.deepEqual(calls.filter(c => c.startsWith('alpha:')), [
    'alpha:transcribe:a1',
    'alpha:download:a1',
    'alpha:pause:a1',
    'alpha:cancel:a1',
    'alpha:remove:a1',
  ])
})

void test('dictation routes feed/stop to the provider that started', async () => {
  calls.length = 0
  await stt.startVoice(sink, { modelId: 'a1' })
  stt.feedVoice(Buffer.alloc(0))
  stt.stopVoice(sink)
  assert.deepEqual(calls, ['alpha:start:a1', 'alpha:feed', 'alpha:stop'])
  await stt.startVoice(sink, { modelId: 'b1' })
  stt.feedVoice(Buffer.alloc(0))
  stt.stopVoice(sink)
  assert.deepEqual(calls.slice(3), ['beta:start:b1', 'beta:feed', 'beta:stop'])
})

void test('a disposed provider stops serving and an unregistered configured provider fails loud', async () => {
  const temp = stt.register({
    id: 'temp',
    modelIds: () => ['t1'],
    listModels: () => [{ id: 't1', label: 't', displayLabel: 'Temp', sizeBytes: 1, downloaded: false }],
    start: async () => undefined,
    feed: () => undefined,
    stop: () => undefined,
    transcribe: async () => 'temp-text',
  })
  assert.equal(await stt.transcribePcm(Buffer.alloc(0), { modelId: 't1' }), 'temp-text')
  temp()
  const config = loadConfig()
  config.defaults.stt = { provider: 'temp' }
  writeConfig(config)
  reloadConfig()
  await assert.rejects(() => stt.transcribePcm(Buffer.alloc(0)), /not registered/u)
  alpha()
  beta()
})
