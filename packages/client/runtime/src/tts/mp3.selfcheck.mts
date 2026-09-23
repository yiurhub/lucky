// Self-check for the MPEG frame-header parse — the sample rate and channel
// count an AudioDecoder is configured with are read out of the bitstream, and
// a wrong read there is a silent one (Chromium rejects the config or plays at
// the wrong rate). Headers are constructed bit by bit here; no audio needed.
// Run from apps/server:  pnpm selfcheck
//
// This package's tsconfig is a browser program (`"types": []`, no @types/node),
// so `test` and `assert` have no types in it and every call on them reads as
// unsafe to the type-aware rules. The two rules are off for this file alone —
// no other file in the tree is in that position.
/* oxlint-disable typescript/no-unsafe-call, typescript/no-unsafe-member-access */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMp3Format } from './mp3.js'

/** One frame header: 11-bit sync, version, layer III, no CRC, bitrate index
 *  11 (the value is irrelevant here), then the rate index / padding /
 *  channel mode bits under test. */
function header(version: number, rateIdx: number, channelMode: number): Uint8Array {
  const h = (0x7ff << 21) | (version << 19) | (0b01 << 17) | (1 << 16) | (0b1011 << 12) | (rateIdx << 10) | (channelMode << 6)
  return new Uint8Array([(h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff])
}

void test('MPEG-1 reads the three base rates', () => {
  for (const [rateIdx, sampleRate] of [[0, 44100], [1, 48000], [2, 32000]] as const) {
    assert.deepEqual(parseMp3Format(header(3, rateIdx, 0)), { sampleRate, channels: 2 })
  }
})

void test('MPEG-2 halves and MPEG-2.5 quarters the base rate', () => {
  assert.deepEqual(parseMp3Format(header(2, 0, 0)), { sampleRate: 22050, channels: 2 })
  assert.deepEqual(parseMp3Format(header(0, 2, 0)), { sampleRate: 8000, channels: 2 })
})

void test('channel mode 3 is mono, every other mode is stereo', () => {
  assert.equal(parseMp3Format(header(3, 0, 3))?.channels, 1)
  assert.equal(parseMp3Format(header(3, 0, 1))?.channels, 2)
})

void test('a reserved version or rate index is not a frame', () => {
  assert.equal(parseMp3Format(header(1, 0, 0)), undefined)
  assert.equal(parseMp3Format(header(3, 3, 0)), undefined)
})

void test('non-MP3 bytes and short buffers are refused', () => {
  // A RIFF/WAVE header — no sync word, so the caller buffers it instead.
  assert.equal(parseMp3Format(new TextEncoder().encode('RIFF\x00\x00\x00\x00WAVEfmt ')), undefined)
  assert.equal(parseMp3Format(new Uint8Array([0xff, 0xfb, 0x90])), undefined)
  assert.equal(parseMp3Format(new Uint8Array(0)), undefined)
})
