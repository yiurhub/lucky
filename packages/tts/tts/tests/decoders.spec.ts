// Self-check for the decoder layer.
//
// The install reaches the network and the ffmpeg pipe needs a binary this
// machine may not have, so what is pinned here is everything that is true
// without either: the resampler/interleaver against hand-computed bytes, the
// config default, the refusal a decoder the machine cannot run gets, and the
// digest the installer would refuse a substituted download on. The logger
// writes to ~/.lucky/logs, so the isolated home has to be in place before the
// module graph loads.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'lucky-decoders-'))
mkdirSync(join(home, '.lucky'), { recursive: true })
process.env.USERPROFILE = home
process.env.HOME = home
// A pinned binary would answer for the option regardless of what is installed.
delete process.env.LUCKY_FFMPEG

const { decoderStatus, decodeToPcm, installFfmpeg, pcm16, selectedDecoder, sha256File } = await import('@lucky/tts/decoders.js')
const { loadConfig, reloadConfig, writeConfig } = await import('@lucky/settings/store.js')

void test('a block already in the declared format is interleaved to s16le as it stands', () => {
  const bytes = pcm16([Float32Array.from([0, 0.25, 0.75, 1, -1])], 5, 24000, { rate: 24000, channels: 1 })
  assert.deepEqual([...bytes], [0x00, 0x00, 0x00, 0x20, 0xff, 0x5f, 0xff, 0x7f, 0x00, 0x80])
})

void test('a sample beyond full scale saturates instead of wrapping', () => {
  const bytes = pcm16([Float32Array.from([1.5, -1.5])], 2, 24000, { rate: 24000, channels: 1 })
  assert.deepEqual([...bytes], [0xff, 0x7f, 0x00, 0x80])
})

void test('a stereo block downmixed to mono averages its channels', () => {
  const bytes = pcm16(
    [Float32Array.from([1, 0]), Float32Array.from([0, 1])],
    2,
    24000,
    { rate: 24000, channels: 1 },
  )
  assert.deepEqual([...bytes], [0x00, 0x40, 0x00, 0x40])
})

void test('a mono block asked for stereo wraps its one channel onto both', () => {
  const bytes = pcm16([Float32Array.from([0.25, -1])], 2, 24000, { rate: 24000, channels: 2 })
  assert.deepEqual([...bytes], [0x00, 0x20, 0x00, 0x20, 0x00, 0x80, 0x00, 0x80])
})

void test('a block at twice the declared rate keeps every other sample', () => {
  const bytes = pcm16([Float32Array.from([0.25, 0.5, 0.75, 1])], 4, 48000, { rate: 24000, channels: 1 })
  assert.deepEqual([...bytes], [0x00, 0x20, 0xff, 0x5f])
})

void test('a block below the declared rate interpolates between its neighbours', () => {
  const bytes = pcm16([Float32Array.from([0.25, 0.75])], 2, 16000, { rate: 32000, channels: 1 })
  assert.deepEqual([...bytes], [0x00, 0x20, 0x00, 0x40, 0xff, 0x5f, 0xff, 0x5f])
})

void test('a rate that is not a whole multiple promises only the sample count', () => {
  const bytes = pcm16([Float32Array.from([0, 0, 0, 0])], 4, 16000, { rate: 24000, channels: 2 })
  // floor(4 * 24000 / 16000) frames, two channels, two bytes each.
  assert.equal(bytes.length, 6 * 2 * 2)
})

void test('both decoders are reported, and the bundled one is always available', () => {
  const status = decoderStatus()
  assert.deepEqual(status.map(d => d.id), ['wasm', 'ffmpeg'])
  assert.equal(status[0].available, true)
  // The option answers for whatever this machine resolves — PATH included — so
  // what is pinned is that a miss says why rather than reporting nothing.
  if (!status[1].available) assert.equal(typeof status[1].detail, 'string')
})

void test('the default is wasm, and a decoder the machine cannot run refuses to decode', () => {
  assert.equal(selectedDecoder(), 'wasm')
  const ffmpeg = decoderStatus()[1]
  const config = loadConfig()
  ;(config.defaults.tts as { decoder?: string }).decoder = 'ffmpeg'
  writeConfig(config)
  reloadConfig()
  // Reads back only while `defaults.tts.decoder` is a field the config schema
  // declares: an undeclared one is stripped on the reload and the write above
  // vanishes, which is the one thing this seam cannot paper over.
  assert.equal(selectedDecoder(), 'ffmpeg')
  // A machine that installed one runs the real pipe instead — this check is
  // about the miss, which is what a user who never installed one has.
  if (!ffmpeg.available) {
    assert.throws(
      () => decodeToPcm(new ReadableStream<Uint8Array>(), { rate: 24000, channels: 1 }),
      /ffmpeg 未安装/,
    )
  }
})

void test('a download hashes to its own digest, so a substituted one is a mismatch', async () => {
  const file = join(home, 'payload.bin')
  writeFileSync(file, 'abc')
  // Hand-computed: sha256("abc").
  assert.equal(await sha256File(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  // What the installer compares against the digest it pinned.
  assert.notEqual(await sha256File(file), '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00')
})

void test('installFfmpeg announces its failure through onSettled', async () => {
  const savedPath = process.env.PATH
  const savedFetch = globalThis.fetch
  process.env.PATH = ''
  globalThis.fetch = (async () => { throw new Error('offline') }) as typeof fetch
  try {
    if (decoderStatus()[1].available) return
    const result = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      assert.equal(installFfmpeg(r => resolve(r)), true)
    })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /offline/)
  } finally {
    process.env.PATH = savedPath
    globalThis.fetch = savedFetch
  }
})
