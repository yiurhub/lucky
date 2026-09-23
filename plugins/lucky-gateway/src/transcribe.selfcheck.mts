// Self-check for the inbound-voice transcription's edges that do not need a
// recognizer. Run from apps/server:  pnpm selfcheck
//
// The wordings a transcribed clip can produce are hermes' (run_inbound.py
// :2006/2037/2046) and each exists to stop a specific failure: a reason in
// history makes the model sell STT setup, a "the user sent a voice message…"
// wrapper makes it comment on voice mode, and empty quotes make it answer
// nothing. Only the edges reachable without loading a model are covered here —
// an attachment no recognizer is ever asked about, and the prefix rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { transcribeInbound } = await import('./transcribe.js')

void test('an attachment no recognizer can read keeps its placeholder', async () => {
  // A non-voice kind, and a voice note whose bytes never arrived, must come
  // back untouched — otherwise the placeholder the adapter built disappears
  // and the model is told nothing about the file at all.
  const doc = { kind: 'file' as const, name: 'report.pdf', data: 'AAAA' }
  const voiceless = { kind: 'voice' as const, name: 'note.ogg' }
  const { rest, prefix, echo } = await transcribeInbound([doc, voiceless], true)
  assert.deepEqual(rest, [doc, voiceless])
  assert.equal(prefix, '')
  assert.deepEqual(echo, [])
})

