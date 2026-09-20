// Self-check for the llm-pi-ai projection (`section-profile.ts`).
// Run from apps/server:  pnpm selfcheck
//
// The bug this pins: the projection used to rebuild each row from a hand-picked
// field list, so a model's `output` modalities and its `cost` never reached the
// dsh section — they lived in memory only and were gone on the next boot (the
// section's would-be "closed schema" keeps keys it does not declare). Two
// checks over dsh's own schema pin the round trip on top of the row shape.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '@deepseek-ai/dsh-llm-pi-ai'
import { DEFAULT_MAX_TOKENS, chatRows, desiredProfile, modalityOf } from './section-profile.js'
import type { Provider } from '@lucky/settings'

const provider = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  api: 'openai_chat',
  models: [
    {
      id: 'chat-1',
      name: 'Chat One',
      input: ['text', 'image'],
      output: ['text'],
      contextWindow: 128_000,
      maxTokens: 8_192,
      cost: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.1 },
      url: 'https://api.example.com/v1/generate',
    },
    // Non-chat rows never reach the section, whatever they carry.
    { id: 'tts-1', name: 'TTS', input: ['tts'], output: ['audio'] },
    { id: 'image-1', name: 'Image', input: ['text'], output: ['image'] },
  ],
} as unknown as Provider

void test('a model row reaches the section whole', () => {
  const rows = chatRows(provider)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], {
    id: 'chat-1',
    name: 'Chat One',
    contextWindow: 128_000,
    maxTokens: 8_192,
    input: ['text', 'image'],
    output: ['text'],
    cost: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.1 },
    url: 'https://api.example.com/v1/generate',
    reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' },
  })
})

void test('non-chat rows are not projected', () => {
  assert.deepEqual(chatRows(provider).map(r => r.id), ['chat-1'])
  assert.deepEqual(modalityOf({ input: ['tts', 'text'] }), ['text'])
  assert.deepEqual(modalityOf({ input: ['text', 'image'] }), ['text', 'image'])
})

void test('the effort flag projects onto the pi-ai spelling, not its own', () => {
  const noEffort = { ...provider, models: [{ id: 'm', name: 'M', input: ['text'], effort: false }] } as unknown as Provider
  const [row] = chatRows(noEffort)
  assert.equal(row?.reasoningEfforts, false)
  assert.equal('effort' in (row ?? {}), false)
})

void test('the filled output budget is not declared as a request default', () => {
  // dsh sends a declared `maxTokens` on every call and only a declared one, so
  // lucky's fill (which is not the model's cap and nobody chose) stays out.
  const filled = {
    ...provider,
    models: [{ id: 'm', name: 'M', input: ['text'], maxTokens: DEFAULT_MAX_TOKENS }],
  } as unknown as Provider
  assert.equal('maxTokens' in (chatRows(filled)[0] ?? {}), false)

  // A real cap — the catalog's, or one a person set — is still declared.
  const capped = {
    ...provider,
    models: [{ id: 'm', name: 'M', input: ['text'], maxTokens: 131_072 }],
  } as unknown as Provider
  assert.equal(chatRows(capped)[0]?.maxTokens, 131_072)

  // The filled value never reaches the profile dsh reads.
  assert.equal(desiredProfile('example', filled)?.models?.[0]?.maxTokens, undefined)
})

void test('dsh keeps the row’s lucky-side facts', () => {
  const profile = desiredProfile('example', provider)
  // The whole profile round-trips through the schema dsh itself registers.
  const resolved = Config({ providers: { example: profile } }).providers.example
  assert.deepEqual(resolved?.models?.[0]?.cost, { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.1 })
  assert.deepEqual(resolved?.models?.[0]?.output, ['text'])
  assert.equal(resolved?.models?.[0]?.url, 'https://api.example.com/v1/generate')
  assert.equal(resolved?.models?.[0]?.contextWindow, 128_000)
})

void test('a profile with no chat model is not written at all', () => {
  const nonChat = { ...provider, models: [{ id: 'tts-1', input: ['tts'], output: ['audio'] }] } as unknown as Provider
  assert.equal(desiredProfile('example', nonChat), undefined)
})
