// Self-check for the speech recognizer, run from apps/server:  pnpm selfcheck
//
// The recognizer itself needs the native addon, a downloaded model and audio;
// what is pinned here is what can be wrong without any of those — that the
// package loads on bare node (no Electron, no eager native load), that its
// model list is the shared catalog, and that a download failure reaches the
// user in their own terms.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VOICE_MODELS } from '@lucky/contracts/app-config.js'

const { listVoiceModels, friendlyError } = await import('./index.js')

void test('the package loads with no Electron, and lists the shared catalog', async () => {
  const rows = await listVoiceModels()
  assert.deepEqual(rows.map(r => r.id), VOICE_MODELS.map(m => m.id))
  for (const row of rows) {
    assert.equal(typeof row.downloaded, 'boolean')
    assert.ok(row.sizeBytes > 0)
  }
})

void test('a network-class download failure is guidance, anything else stays verbatim', () => {
  assert.match(friendlyError(new Error('getaddrinfo ENOTFOUND huggingface.co')), /LUCKY_HF_MIRROR/)
  assert.equal(friendlyError(new Error('模型下载失败 HTTP 404')), '模型下载失败 HTTP 404')
})
