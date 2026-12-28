// Self-check for the llm-pi-ai projection (`section-profile.ts`).
//
//
// Pins the dsh-native profile contract: a model row travels whole (including
// the fields pi-ai does not declare but the section keeps), lucky writes no
// invented defaults into dsh's schema, an existing row's dsh-owned fields
// survive an edit, and a protocol dsh cannot serve fails loud.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { Config } from '@deepseek-ai/dsh-llm-pi-ai'
import { chatRows, desiredProfile, modalityOf, type PiAiModelRow, type PiAiProfile } from '@lucky/dsh-providers/section-profile.js'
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
  })
  assert.equal('reasoningEfforts' in (rows[0] ?? {}), false)
})

void test('non-chat rows are not projected', () => {
  assert.deepEqual(chatRows(provider).map(r => r.id), ['chat-1'])
  assert.deepEqual(modalityOf({ input: ['tts', 'text'] }), ['text'])
  assert.deepEqual(modalityOf({ input: ['text', 'image'] }), ['text', 'image'])
})

void test('a protocol dsh cannot serve fails loud', () => {
  const bogus = { ...provider, api: 'bogus' }
  assert.throws(() => desiredProfile('example', bogus), /cannot serve/u)
  const gemini = desiredProfile('example', { ...provider, api: 'gemini_native' })
  assert.equal(gemini?.api, 'google-generative-ai')
  assert.doesNotThrow(() => Config({ providers: { example: gemini } }))
})

void test('an existing profile keeps fields lucky does not own', () => {
  const existing: PiAiProfile = {
    apiKeyEnv: 'CUSTOM_KEY',
    retryPolicy: { mode: 'normal', maxRetries: 2 },
    models: [{
      id: 'chat-1',
      input: ['text'],
      compat: { thinkingFormat: 'deepseek' },
      customField: 'kept',
    }],
  }
  const profile = desiredProfile('example', provider, existing)
  assert.ok(profile)
  assert.equal(profile.apiKeyEnv, 'CUSTOM_KEY')
  assert.deepEqual(profile.retryPolicy, { mode: 'normal', maxRetries: 2 })
  const row = profile.models?.[0]
  assert.deepEqual(row?.compat, { thinkingFormat: 'deepseek' })
  assert.equal(row?.customField, 'kept')
  assert.equal(row?.name, 'Chat One')
  // A fresh route gets the conventional derived reference when it carries a key.
  assert.equal(desiredProfile('fresh', provider)?.apiKeyEnv, 'FRESH_API_KEY')
})

void test('reasoningEfforts is projected and validated by dsh', () => {
  const efforts = { off: null, low: 'low', high: 'high' }
  const thinking = {
    ...provider,
    models: [{ ...provider.models[0], reasoningEfforts: efforts }],
  } as unknown as Provider
  const profile = desiredProfile('example', thinking)
  assert.deepEqual(profile?.models?.[0]?.reasoningEfforts, efforts)
  const stored = Config({ providers: { example: profile } }).providers.get().example
  assert.deepEqual((stored?.models?.[0] as PiAiModelRow | undefined)?.reasoningEfforts, efforts)
  // Lucky owns the field now: omitting it on save clears it again.
  const cleared = desiredProfile('example', provider, profile)
  assert.equal(cleared?.models?.[0]?.reasoningEfforts, undefined)
  // `false` pins a non-reasoning model and the dsh schema accepts it.
  const off = { ...provider, models: [{ ...provider.models[0], reasoningEfforts: false }] } as unknown as Provider
  const offProfile = desiredProfile('example', off)
  assert.ok(offProfile)
  assert.doesNotThrow(() => Config({ providers: { example: offProfile } }))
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

void test('dsh 0.4 compat fields survive an edit and pass dsh validation', () => {
  const existing: PiAiProfile = {
    models: [{
      id: 'chat-1',
      input: ['text'],
      compat: { thinkingFormat: 'openai', thinkingConfig: 'level', requiresToolCallId: true },
    }],
  }
  const profile = desiredProfile('example', provider, existing)
  assert.ok(profile)
  assert.deepEqual(profile.models?.[0]?.compat, {
    thinkingFormat: 'openai',
    thinkingConfig: 'level',
    requiresToolCallId: true,
  })
  assert.doesNotThrow(() => Config({ providers: { example: profile } }))
})
