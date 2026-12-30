// Self-check for the default TTS plugin: JSON template substitution, response
// envelope parsing, descriptor discovery, configurable JSON channels and its
// Cordis service registration.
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
  pickAudio,
  substituteTemplate,
} = await import('@lucky/tts-default')
const { default: TtsServicePlugin } = await import('@lucky/tts')

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

void test('a template keeps typed whole placeholders, stringifies substrings and leaves unknowns', () => {
  assert.deepEqual(
    substituteTemplate({ text: ':text', speed: ':speed', line: ':voice/:speed', missing: ':nope', list: [':speed'] }, {
      text: 'hello',
      voice: 'v',
      speed: 1.5,
    }),
    { text: 'hello', speed: 1.5, line: 'v/1.5', missing: ':nope', list: [1.5] },
  )
})

void test('response envelopes walk the known audio shapes and decode hex', () => {
  assert.equal(pickAudio({ data: { data: { audio: 'aa' } } }), 'aa')
  assert.equal(pickAudio({ data: { audio: 'bb' } }), 'bb')
  assert.equal(pickAudio({ audio: 'cc' }), 'cc')
  assert.equal(pickAudio({ data: {} }), undefined)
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

void test('the HTTP channel honors JSON audioPath/audioEncoding and streams audio responses', async () => {
  const engine = httpTtsProvider.createEngine(
    {
      id: 'acme/voice',
      provider: 'http',
      url: 'https://acme.test/tts',
      options: { audioPath: 'result.audio', audioEncoding: 'base64' },
    },
    { config: { primary: 'edge' }, providers: {} },
  )
  const fetchMock = vi.fn(async () => new Response(
    JSON.stringify({ result: { audio: Buffer.from('spoken').toString('base64') } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const stream = await engine.synthesize({ text: 'hello', voice: 'v' })
    assert.equal(await new Response(stream).text(), 'spoken')
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    assert.equal(call[0], 'https://acme.test/tts')
    assert.deepEqual(JSON.parse(call[1].body), { text: 'hello', voice: 'v', model: 'voice' })
  } finally {
    vi.unstubAllGlobals()
  }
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
