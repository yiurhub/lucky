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
import { chatRows, desiredProfile, modalityOf, type PiAiModelRow } from './section-profile.js'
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

void test('a declared output budget is written as it stands', () => {
  const capped = {
    ...provider,
    models: [
      { id: 'm', name: 'M', input: ['text'], maxTokens: 256_000 },
      { id: 'n', name: 'N', input: ['text'], maxTokens: 131_072 },
    ],
  } as unknown as Provider
  // dsh's own write is `{...model}`: whatever the row holds, including the
  // output budget, lands in the section unchanged. A model that declares none
  // carries none — dsh resolves its own default for it (`defaultMaxTokens`).
  assert.deepEqual(chatRows(capped).map(r => r.maxTokens), [256_000, 131_072])
  assert.equal(desiredProfile('example', capped)?.models?.[1]?.maxTokens, 131_072)
})

void test('dsh keeps the row’s lucky-side facts', () => {
  const profile = desiredProfile('example', provider)
  assert.ok(profile)
  // The whole profile round-trips through the schema dsh itself registers.
  // The section's `providers` is a volatile config reference in dsh 0.1.7
  // (`Config` → `Volatile<Record<string, PiAiProviderProfile>>`), so the
  // validated section is read back through `get()`.
  const stored = Config({ providers: { example: profile } }).providers.get().example
  // Read back as the row lucky wrote: a model row declares no cost, output or
  // url, and the schema keeps keys it does not declare, so they arrive whole.
  const row = stored?.models?.[0] as PiAiModelRow | undefined
  assert.deepEqual(row?.cost, { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.1 })
  assert.deepEqual(row?.output, ['text'])
  assert.equal(row?.url, 'https://api.example.com/v1/generate')
  assert.equal(row?.contextWindow, 128_000)
})

void test('a profile with no chat model is not written at all', () => {
  const nonChat = { ...provider, models: [{ id: 'tts-1', input: ['tts'], output: ['audio'] }] } as unknown as Provider
  assert.equal(desiredProfile('example', nonChat), undefined)
})
