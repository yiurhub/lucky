// Removing a voice model must only delete the model it names: an unknown id
// must not fall back to the catalog's default entry and wipe it.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test, vi } from 'vitest'
import { VOICE_MODELS } from '@lucky/contracts/app-config.js'

const home = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  home.dir = mkdtempSync(join(actual.tmpdir(), 'lucky-stt-remove-'))
  return { ...actual, homedir: () => home.dir }
})

afterAll(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

const { removeVoiceModel } = await import('@lucky/stt')

void test('removing an unknown model id refuses instead of deleting the default model', async () => {
  const defaultId = VOICE_MODELS[0]!.id
  const dir = join(home.dir, '.lucky', 'voice-models', defaultId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'keep.txt'), 'model bytes')

  await assert.rejects(removeVoiceModel('no-such-model'), /unknown voice model/u)
  assert.equal(existsSync(join(dir, 'keep.txt')), true)

  await removeVoiceModel(defaultId)
  assert.equal(existsSync(dir), false)
})
