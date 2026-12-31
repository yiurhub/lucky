// Adding or editing a TTS engine on an existing provider must round-trip the
// provider's presentation facts and meta instead of wiping them, and must not
// leak the effective row's transient `source` tag into the stored payload.
import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'

interface ProviderRow {
  id: string
  source: 'local' | 'default'
  baseUrl: string
  apiKey: string
  api: string
  displayName: string
  icon: string
  iconColor: string
  category: string
  apiKeyField: string
  providerType: string
  websiteUrl: string
  meta: { usage_script: { enabled: boolean } }
  models: Array<{ id: string; name: string; input: string[]; url?: string }>
}

const state = vi.hoisted(() => ({
  store: undefined as unknown as ProviderRow,
  writes: [] as Array<{ op: 'add' | 'update'; id: string; payload: Record<string, unknown> }>,
  installStarted: true,
  installSettled: undefined as undefined | ((result: { ok: true } | { ok: false; error: string }) => void),
  events: [] as Array<{ event: string; payload: unknown }>,
}))

vi.mock('@lucky/providers', () => ({
  addProvider: async (id: string, payload: Record<string, unknown>) => {
    state.writes.push({ op: 'add', id, payload })
    return payload
  },
  updateProvider: async (id: string, payload: Record<string, unknown>) => {
    state.writes.push({ op: 'update', id, payload })
    return payload
  },
  getEffectiveProvider: (id: string) => (state.store.id === id ? state.store : undefined),
  getEffectiveProviders: () => ({ [state.store.id]: state.store }),
}))

vi.mock('@lucky/tts/decoders.js', () => ({
  decoderStatus: () => [],
  ffmpegInstalling: () => false,
  installFfmpeg: (onSettled?: (result: { ok: true } | { ok: false; error: string }) => void) => {
    state.installSettled = onSettled
    return state.installStarted
  },
  selectedDecoder: () => 'wasm',
}))

vi.mock('@lucky/tts/pcm.js', () => ({
  pcmContentType: () => 'audio/pcm',
  pcmStream: () => undefined,
}))

vi.mock('@lucky/settings/store.js', () => ({
  loadConfig: () => ({ defaults: { tts: { primary: 'other/chat-1' } } }),
  reloadConfig: () => undefined,
  writeConfig: () => undefined,
}))

vi.mock('@lucky/persona', () => ({ getSessionPersona: async () => ({ id: 'lucky', name: 'LUCKY' }) }))

vi.mock('@lucky/live2d/models.js', () => ({
  listModels: async () => [],
  modelResources: async () => ({}),
  resolveModel: async () => null,
}))

const tts = {
  listEngines: () => [],
  rebuild: () => undefined,
  getEngine: () => undefined,
  synthesize: async () => { throw new Error('unused') },
  voicesAll: () => ({}),
  voicesFor: () => [],
  voiceFor: () => '',
  engineForPersona: () => 'edge',
}

vi.mock('@lucky/agent-runtime', () => ({
  getAgentContext: async () => ({ tts }),
  getAgentTurns: async () => { throw new Error('unused') },
  isAgentRuntimeReady: () => false,
}))

vi.mock('@lucky/agent/index.js', () => ({ DEFAULT_SESSION: 'main' }))

vi.mock('@lucky/events', () => ({
  dispatch: (event: string, payload?: unknown) => { state.events.push({ event, payload }) },
  EVENTS: { TTS_DECODERS_CHANGED: 'tts:decoders-changed' },
}))

const { handlers } = await import('@lucky/api-server/rpc/media.js')

const provider = (): ProviderRow => ({
  id: 'acme',
  source: 'local',
  baseUrl: 'https://api.acme.test/v1',
  apiKey: 'sk-test',
  api: 'openai_chat',
  displayName: 'Acme',
  icon: 'acme',
  iconColor: '#123456',
  category: 'custom',
  apiKeyField: 'ANTHROPIC_API_KEY',
  providerType: 'oauth',
  websiteUrl: 'https://acme.test',
  meta: { usage_script: { enabled: true } },
  models: [{ id: 'chat-1', name: 'Chat', input: ['text'] }],
})

beforeEach(() => {
  state.store = provider()
  state.writes.length = 0
  state.installStarted = true
  state.installSettled = undefined
  state.events.length = 0
})

void test('createEngine keeps the existing provider facts and appends the engine model', async () => {
  await handlers['tts.createEngine']({
    providerId: 'acme',
    modelId: 'tts-1',
    displayName: 'Voice',
    url: 'https://api.acme.test/tts',
  })
  const write = state.writes.at(-1)
  assert.equal(write?.op, 'update')
  assert.equal(write?.id, 'acme')
  const payload = write?.payload ?? {}
  assert.equal(payload.iconColor, '#123456')
  assert.equal(payload.category, 'custom')
  assert.equal(payload.apiKeyField, 'ANTHROPIC_API_KEY')
  assert.equal(payload.providerType, 'oauth')
  assert.equal(payload.websiteUrl, 'https://acme.test')
  assert.deepEqual(payload.meta, { usage_script: { enabled: true } })
  assert.equal('source' in payload, false)
  assert.deepEqual((payload.models as Array<{ id: string }>).map(m => m.id), ['chat-1', 'tts-1'])
})

void test('updateEngine does not store the effective row source tag', async () => {
  await handlers['tts.updateEngine']({
    providerId: 'acme',
    modelId: 'chat-1',
    displayName: 'Chat renamed',
  })
  const payload = state.writes.at(-1)?.payload ?? {}
  assert.equal('source' in payload, false)
  assert.equal(payload.iconColor, '#123456')
  assert.deepEqual(payload.meta, { usage_script: { enabled: true } })
})

void test('installFfmpeg pushes decoder start and settle state to the bus', () => {
  assert.deepEqual(handlers['tts.installFfmpeg']({}), { started: true })
  state.installSettled?.({ ok: false, error: 'offline' })
  assert.deepEqual(state.events, [
    { event: 'tts:decoders-changed', payload: { installing: true } },
    { event: 'tts:decoders-changed', payload: { installing: false, ok: false, error: 'offline' } },
  ])

  state.events.length = 0
  state.installStarted = false
  assert.deepEqual(handlers['tts.installFfmpeg']({}), { ok: true })
  assert.deepEqual(state.events, [])
})
