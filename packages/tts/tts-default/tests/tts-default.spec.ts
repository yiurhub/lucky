// Self-check for the default TTS plugin: HTTP request-body templates, uniform
// response decoding, descriptor discovery, option validation and its Cordis
// service registration.
import { afterAll, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { TtsService } from '@lucky/tts'

const home = mkdtempSync(join(tmpdir(), 'lucky-tts-default-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
process.env.LUCKY_LOG_STDOUT = '1'
process.env.LUCKY_LOG_LEVEL = 'silent'

vi.mock('@lucky/providers', () => ({
  getEffectiveProvider: () => ({ apiKey: 'sk-test' }),
  getEffectiveProviders: () => ({}),
  onStoreChange: () => () => undefined,
}))

const {
  apply,
  edgeTtsProvider,
  hexToBytes,
  httpTtsProvider,
} = await import('@lucky/tts-default')
const { default: TtsServicePlugin } = await import('@lucky/tts')

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

const context = { config: { primary: 'edge' }, providers: {} } as never

const createEngine = (options?: Record<string, unknown>, id = 'acme/voice') =>
  httpTtsProvider.createEngine(
    { id, provider: 'http', url: 'https://acme.test/tts', ...(options === undefined ? {} : { options }) },
    context,
  )

void test('hexToBytes decodes a hex string', () => {
  assert.deepEqual([...hexToBytes('0a1b')], [0x0a, 0x1b])
})

void test('discovery includes only provider models that declare TTS input and a url', () => {
  const specs = httpTtsProvider.discover?.({
    config: { primary: 'edge' },
    providers: {
      acme: {
        id: 'acme',
        baseUrl: 'https://acme.test/v1',
        apiKey: 'k',
        api: 'openai_chat',
        displayName: 'Acme',
        models: [
          { id: 'voice', name: 'Voice', input: ['tts'], url: 'https://acme.test/tts' },
          { id: 'no-url', name: 'No URL', input: ['tts'] },
          { id: 'chat', name: 'Chat', input: ['text'], url: 'https://acme.test/chat' },
        ],
      },
    } as never,
  })
  assert.deepEqual(specs, [{ id: 'acme/voice', provider: 'http', url: 'https://acme.test/tts' }])
})

void test('the HTTP channel posts the templated preset body exactly', async () => {
  const engine = createEngine({
    preset: {
      model: '{{model}}',
      input: { text: 'say {{text}} to {{voice}}', speed: '{{speed}}' },
      stream: false,
      extra: 'keep',
    },
  })
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' },
  }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const stream = await engine.synthesize({ text: 'hello', voice: 'v', speed: 1.5, volume: 0.5, pitch: 2 })
    assert.deepEqual([...new Uint8Array(await new Response(stream).arrayBuffer())], [1, 2, 3])
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string; headers: Record<string, string> }]
    assert.equal(call[0], 'https://acme.test/tts')
    assert.equal(call[1].headers.Authorization, 'Bearer sk-test')
    assert.deepEqual(JSON.parse(call[1].body), {
      model: 'voice',
      input: { text: 'say hello to v', speed: 1.5 },
      stream: false,
      extra: 'keep',
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('a preset without a model placeholder does not get model or flat request fields merged', async () => {
  const engine = createEngine({ preset: { input: '{{text}}', voice: '{{voice}}' } })
  const fetchMock = vi.fn(async () => new Response('raw', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await engine.synthesize({ text: 'hello', voice: 'v', speed: 1.5, volume: 0.5 })
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    assert.deepEqual(JSON.parse(call[1].body), { input: 'hello', voice: 'v' })
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('a root-array preset is sent as a JSON array body', async () => {
  const engine = createEngine({ preset: ['{{text}}', { voice: '{{voice}}', speed: '{{speed}}' }] })
  const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await engine.synthesize({ text: 'hello', voice: 'v', speed: 1.5 })
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    assert.deepEqual(JSON.parse(call[1].body), ['hello', { voice: 'v', speed: 1.5 }])
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('without a preset the flat body is sent and no model is forced', async () => {
  const engine = createEngine()
  const fetchMock = vi.fn(async () => new Response('raw', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await engine.synthesize({ text: 'hello', voice: 'v', speed: 1.5, volume: 0.5 })
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    assert.deepEqual(JSON.parse(call[1].body), { text: 'hello', voice: 'v', speed: 1.5, volume: 0.5 })
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('the HTTP channel streams raw response bytes through without sniffing JSON', async () => {
  const engine = createEngine()
  const fetchMock = vi.fn(async () => new Response('{"audio":"aa"}', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const stream = await engine.synthesize({ text: 'hello', voice: 'v' })
    assert.equal(await new Response(stream).text(), '{"audio":"aa"}')
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('a JSON response is decoded only from the configured path and encoding', async () => {
  const base64Engine = createEngine({
    response: { type: 'json', path: 'result.audio', encoding: 'base64' },
  })
  const base64Fetch = vi.fn(async () => new Response(
    JSON.stringify({ result: { audio: Buffer.from('spoken').toString('base64') } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ))
  vi.stubGlobal('fetch', base64Fetch)
  try {
    const stream = await base64Engine.synthesize({ text: 'hello', voice: 'v' })
    assert.equal(await new Response(stream).text(), 'spoken')
  } finally {
    vi.unstubAllGlobals()
  }

  const hexEngine = createEngine({
    response: { type: 'json', path: 'data.audio', encoding: 'hex' },
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { audio: '0a1b' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
  try {
    const stream = await hexEngine.synthesize({ text: 'hello', voice: 'v' })
    assert.deepEqual([...new Uint8Array(await new Response(stream).arrayBuffer())], [0x0a, 0x1b])
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('JSON response failures name the provider, model and path', async () => {
  const engine = createEngine({
    response: { type: 'json', path: 'data.audio', encoding: 'base64' },
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
  try {
    await assert.rejects(
      () => engine.synthesize({ text: 'hello', voice: 'v' }),
      /TTS acme voice: response has no audio at "data\.audio"/u,
    )
  } finally {
    vi.unstubAllGlobals()
  }

  vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
  try {
    await assert.rejects(
      () => engine.synthesize({ text: 'hello', voice: 'v' }),
      /TTS acme voice: response is not JSON/u,
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('missing template variables fail loud before any request is sent', async () => {
  const engine = createEngine({ preset: { input: '{{text}}', speed: '{{speed}}' } })
  const fetchMock = vi.fn(async () => new Response('never', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    await assert.rejects(
      () => engine.synthesize({ text: 'hello', voice: 'v' }),
      /TTS acme voice: Template variable "speed" is missing/u,
    )
    assert.equal(fetchMock.mock.calls.length, 0)
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('non-2xx responses report provider, model, status and body', async () => {
  const engine = createEngine()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('bad key', { status: 401 })))
  try {
    await assert.rejects(
      () => engine.synthesize({ text: 'hello', voice: 'v' }),
      /TTS acme voice 401: bad key/u,
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

void test('descriptor options and response config are validated at build time', () => {
  assert.throws(() => createEngine({ audioPath: 'data.audio' }), /"audioPath" is not supported/u)
  assert.throws(() => createEngine({ preset: 'text' }), /preset must be a JSON object or array/u)
  assert.throws(() => createEngine({ response: { type: 'xml' } }), /response\.type/u)
  assert.throws(
    () => createEngine({ response: { type: 'json', path: '', encoding: 'base64' } }),
    /response\.path/u,
  )
  assert.throws(
    () => createEngine({ response: { type: 'json', path: 'data.audio', encoding: 'utf8' } }),
    /response\.encoding/u,
  )
  assert.throws(
    () => createEngine({ response: { type: 'json', path: 'data.audio', encoding: 'hex', extra: true } }),
    /response\.extra is not supported/u,
  )
  assert.throws(
    () => httpTtsProvider.createEngine(
      { id: 'acme/voice', provider: 'http', url: 'https://acme.test/tts', options: [] },
      context,
    ),
    /options must be a JSON object/u,
  )
})

void test('the plugin registers both channels and its Edge voice table on ctx.tts', async () => {
  const ctx = new Context()
  const serviceFiber = ctx.plugin(TtsServicePlugin)
  await serviceFiber
  const pluginFiber = ctx.plugin({ name: '@lucky/tts-default', inject: ['tts'], apply })
  await pluginFiber
  const tts = ctx.get('tts') as TtsService
  assert.ok(tts.listEngines().some(engine => engine.id === 'edge'))
  assert.deepEqual(tts.voicesFor('edge').map(v => v.id), ['zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural', 'zh-CN-YunjianNeural', 'zh-CN-XiaoyiNeural'])
  assert.equal(edgeTtsProvider.id, 'edge')
  assert.equal(httpTtsProvider.id, 'http')
  await pluginFiber.dispose()
  assert.equal(tts.listEngines().some(engine => engine.id === 'edge'), false)
  assert.deepEqual(tts.voicesFor('edge'), [])
  await serviceFiber.dispose()
})
