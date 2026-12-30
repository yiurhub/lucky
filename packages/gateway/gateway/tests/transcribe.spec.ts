// Self-check for the inbound-voice transcription's edges that do not need a
// recognizer.
//
// The wordings a transcribed clip can produce are hermes' (run_inbound.py
// :2006/2037/2046) and each exists to stop a specific failure: a reason in
// history makes the model sell STT setup, a "the user sent a voice message…"
// wrapper makes it comment on voice mode, and empty quotes make it answer
// nothing. Only the edges reachable without loading a model are covered here —
// an attachment no recognizer is ever asked about, and the prefix rule.
import { test } from 'vitest'
import assert from 'node:assert/strict'

const { transcribeInbound } = await import('@lucky/gateway/transcribe.js')
const never = (): Promise<string> => Promise.reject(new Error('unused'))

void test('an attachment no recognizer is ever asked about comes back untouched', async () => {
  // A non-voice kind, and a voice note whose bytes never arrived, must both
  // survive: the first rides the turn as a file block, the second is named in
  // the prompt text — dropping either tells the model nothing was sent.
  const doc = { kind: 'file' as const, name: 'report.pdf', data: 'AAAA' }
  const voiceless = { kind: 'voice' as const, name: 'note.ogg' }
  const { rest, prefix, echo } = await transcribeInbound(never, [doc, voiceless], true)
  assert.deepEqual(rest, [doc, voiceless])
  assert.equal(prefix, '')
  assert.deepEqual(echo, [])
})

void test('a clip nothing can decode is noted and still rides the turn', async () => {
  // hermes caches an untranscribed voice so its bytes stay reachable
  // (run_inbound.py:2006) — the note alone would leave the model guessing.
  const clip = { kind: 'voice' as const, name: 'note.ogg', data: Buffer.from('not audio').toString('base64') }
  const { rest, prefix, echo } = await transcribeInbound(never, [clip], true)
  assert.equal(prefix, '[voice message could not be transcribed automatically]\n\n')
  assert.deepEqual(rest, [clip])
  assert.deepEqual(echo, [])
})

