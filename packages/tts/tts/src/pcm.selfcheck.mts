// Self-check for the PCM streaming seam. Run from apps/server:
//   pnpm selfcheck
//
// What is pinned here is everything true before a decoder runs: how an engine's
// config entry projects onto a format, the header that format is declared in,
// the pass-through a `pcm` engine takes, and the degradation a `transcode`
// engine falls into when the selected decoder cannot run. The config store must
// see an isolated home before the module graph loads — this check never touches
// the real ~/.lucky store — and the logger is sent to stdout at silent level,
// so the one warn below never opens the real log sink.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'lucky-pcm-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
process.env.LUCKY_LOG_STDOUT = '1'
process.env.LUCKY_LOG_LEVEL = 'silent'

const { PCM_CHANNELS, PCM_RATE, engineStream, pcmContentType, pcmStream } = await import('./pcm.js')
const { decoderStatus } = await import('./decoders.js')
const { loadConfig, reloadConfig, writeConfig } = await import('@lucky/settings/store.js')

const TRANSCODE = { mode: 'transcode', rate: PCM_RATE, channels: PCM_CHANNELS } as const

/** Write one engine's streaming entry the way the route does. */
function writeStream(
  engineId: string,
  entry: { mode: 'pcm' | 'transcode'; rate?: number; channels?: number } | undefined,
): void {
  const config = loadConfig()
  const { [engineId]: _dropped, ...rest } = config.defaults.tts.engineStreams ?? {}
  config.defaults.tts.engineStreams = entry ? { ...rest, [engineId]: entry } : rest
  writeConfig(config)
  reloadConfig()
}

void test('an engine the config never names is not a streaming engine', () => {
  assert.equal(engineStream('nope'), undefined)
})

void test('an unnamed rate and channel count resolve to the declared defaults', () => {
  writeStream('edge', { mode: 'pcm' })
  const config = engineStream('edge')
  assert.deepEqual(config, { mode: 'pcm', rate: PCM_RATE, channels: PCM_CHANNELS })
  assert.ok(config)
  assert.equal(pcmContentType(config), 'audio/pcm; rate=24000; channels=1')
})

void test('an engine with its own format keeps it, and clearing restores the default', () => {
  writeStream('edge', { mode: 'transcode', rate: 44100, channels: 2 })
  assert.deepEqual(engineStream('edge'), { mode: 'transcode', rate: 44100, channels: 2 })
  writeStream('edge', undefined)
  assert.deepEqual(engineStream('edge'), { mode: 'transcode', rate: PCM_RATE, channels: PCM_CHANNELS })
})

void test('pcm bytes pass straight through, untouched', () => {
  const source = new ReadableStream<Uint8Array>()
  assert.equal(pcmStream(source, { mode: 'pcm', rate: PCM_RATE, channels: PCM_CHANNELS }), source)
})

void test('transcode answers with the decoder stream, not the engine bytes', () => {
  // The bundled decoder is always available, so the engine's container never
  // reaches the caller undecoded.
  const source = new ReadableStream<Uint8Array>()
  const stream = pcmStream(source, TRANSCODE)
  assert.ok(stream && stream !== source)
})

void test('a decoder this machine cannot run leaves the engine its own bytes', () => {
  const config = loadConfig()
  config.defaults.tts.decoder = 'ffmpeg'
  writeConfig(config)
  reloadConfig()
  // An installed ffmpeg means there is no miss to check on this machine.
  if (decoderStatus().find(d => d.id === 'ffmpeg')?.available) return
  const source = new ReadableStream<Uint8Array>()
  assert.equal(pcmStream(source, TRANSCODE), undefined)
})
