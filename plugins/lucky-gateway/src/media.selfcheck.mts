// Self-check for the outbound media partition. Run from apps/server:
//   pnpm selfcheck
//
// Which sender a reply's attachment routes to is the whole reason a link in a
// model answer arrives as a playable voice note on one platform and a file on
// another. The rules are hermes' (base.py:43-48 ext sets, base.py:186 the
// telegram exception, scheduler_delivery.py:1144 the partition), so each one
// gets a case here: a drift means a format silently starts shipping through
// the wrong endpoint.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { extractOutboundMedia, mediaKindOf, shouldSendMediaAsAudio } = await import('./media.js')

void test('a reply routes each attachment by extension', () => {
  // scheduler_delivery.py:1144 — audio→voice, video→video, raster→image, else document.
  assert.equal(mediaKindOf('discord', 'note.mp3'), 'voice')
  assert.equal(mediaKindOf('discord', 'clip.mp4'), 'video')
  assert.equal(mediaKindOf('discord', 'shot.png'), 'image')
  assert.equal(mediaKindOf('discord', 'report.pdf'), 'document')
  // A mime the ext set does not know still ships, as a document.
  assert.equal(mediaKindOf('discord', 'archive.7z'), 'document')
})

void test('telegram takes only its own audio formats as a voice bubble', () => {
  // base.py:186 — sendAudio accepts MP3/M4A; other audio is a document unless
  // the reply asked for a voice bubble.
  assert.equal(shouldSendMediaAsAudio('telegram', 'song.mp3'), true)
  assert.equal(shouldSendMediaAsAudio('telegram', 'song.m4a'), true)
  assert.equal(shouldSendMediaAsAudio('telegram', 'clip.wav'), false)
  assert.equal(mediaKindOf('telegram', 'clip.wav'), 'document')
  // The marker routes any format to the voice sender (the adapter transcodes).
  assert.equal(shouldSendMediaAsAudio('telegram', 'clip.wav', true), true)
  assert.equal(mediaKindOf('telegram', 'clip.wav', true), 'voice')
  // Every other platform takes any audio ext.
  assert.equal(shouldSendMediaAsAudio('discord', 'clip.wav'), true)
})

void test('[[as_document]] wins over the audio sender', () => {
  assert.equal(mediaKindOf('discord', 'note.ogg', false, true), 'document')
})

void test('the routing markers are stripped from the reply text', () => {
  const { media, remainder } = extractOutboundMedia('here it is [[audio_as_voice]]\n![v](https://x/a.mp3)')
  assert.equal(media.length, 1)
  assert.equal(media[0]?.source, 'https://x/a.mp3')
  assert.equal(media[0]?.isVoice, true)
  // The marker must never render to the user.
  assert.equal(remainder.includes('[[audio_as_voice]]'), false)

  const plain = extractOutboundMedia('[doc](https://x/r.pdf)')
  assert.equal(plain.media[0]?.asDocument, undefined)
  assert.equal(plain.media[0]?.isVoice, undefined)
})

void test('prose without a media reference stays text', () => {
  const { media, remainder } = extractOutboundMedia('no attachment here, just words')
  assert.equal(media.length, 0)
  assert.equal(remainder, 'no attachment here, just words')
})
