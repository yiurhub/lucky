// Self-check for the default STT plugin: its model catalog and download-error
// guidance load through ctx.stt with no Electron dependency.
import { afterAll, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SttService } from '@lucky/stt'

const home = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  home.dir = mkdtempSync(join(actual.tmpdir(), 'lucky-stt-default-'))
  return { ...actual, homedir: () => home.dir }
})

afterAll(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

const { default: SttServicePlugin } = await import('@lucky/stt')
const { STT_MODELS, apply, friendlyError, sherpaSTTProvider } = await import('@lucky/stt-default')

const ctx = new Context()
const serviceFiber = ctx.plugin(SttServicePlugin)
await serviceFiber
const pluginFiber = ctx.plugin({ name: '@lucky/stt-default', inject: ['stt'], apply })
await pluginFiber
const stt = ctx.get('stt') as SttService

void test('the default plugin loads with no Electron and lists its shared catalog', async () => {
  const rows = await stt.listVoiceModels()
  assert.deepEqual(rows.map(r => r.id), STT_MODELS.map(m => m.id))
  assert.equal(rows[0]?.default, true)
  for (const row of rows) {
    assert.equal(typeof row.downloaded, 'boolean')
    assert.ok(row.sizeBytes > 0)
  }
})

void test('a network-class download failure is guidance, anything else stays verbatim', () => {
  assert.match(friendlyError(new Error('getaddrinfo ENOTFOUND huggingface.co')), /LUCKY_HF_MIRROR/)
  assert.equal(friendlyError(new Error('模型下载失败 HTTP 404')), '模型下载失败 HTTP 404')
})

void test('disposing the plugin retracts the provider from ctx.stt', async () => {
  assert.equal(sherpaSTTProvider.id, 'sherpa-onnx')
  await pluginFiber.dispose()
  assert.deepEqual(await stt.listVoiceModels(), [])
  await serviceFiber.dispose()
})
