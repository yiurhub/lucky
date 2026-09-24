// Self-check for the voice registry. Run from apps/server:
//   pnpm selfcheck
//
// The registry reads ~/.lucky/config.json (the user's own voices and each
// engine's voice), so the isolated home must be in place before the module
// graph loads — this check never touches the real store. What it pins is the
// part that is true whatever the config says: how an engine id splits, that
// each provider answers with its own table, and that a persona's voice wins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'lucky-voices-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home

const { providerFromEngine, VOICES_BY_ENGINE, voicesAll, voicesFor, voiceFor } = await import('./voices.js')

void test('an engine id reports its provider, and `edge` reports itself', () => {
  assert.equal(providerFromEngine('minimax/speech-2.8-hd'), 'minimax')
  assert.equal(providerFromEngine('edge'), 'edge')
})

void test('a provider with no list of its own answers with its own built-ins only', () => {
  assert.deepEqual(voicesFor('edge'), [...(VOICES_BY_ENGINE.edge ?? [])])
  assert.deepEqual(voicesFor('no-such-provider-xyz'), [])
})

void test('the whole registry answers a provider with no row in the provider store', () => {
  // The built-in `edge` engine has no provider row, so a registry keyed off
  // the provider store answered an empty library for the active engine.
  assert.deepEqual(Object.keys(voicesAll()), Object.keys(VOICES_BY_ENGINE))
})

void test('a persona voice outranks the engine, and an engine nobody knows resolves to nothing', () => {
  assert.equal(voiceFor('edge', 'zh-CN-XiaoxiaoNeural'), 'zh-CN-XiaoxiaoNeural')
  assert.equal(voiceFor('no-such-provider-xyz'), '')
})
