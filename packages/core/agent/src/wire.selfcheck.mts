// Self-check for the content-frame prose drain. Run from apps/server:
//   pnpm selfcheck
//
// dsh settles an assistant message as a block list, and a provider/agent path
// may hand that list through as frame data. Only a text block is prose: when
// the drain joined every block's text, reasoning was painted into the reply
// bubble. Every caller of frameText (pet SSE, gateway turn, OpenAI route)
// inherits this rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { frameText } = await import('./wire.js')

void test('a bare string and a content object are prose', () => {
  assert.equal(frameText('hello'), 'hello')
  assert.equal(frameText({ content: 'hello' }), 'hello')
})

void test('part-shaped data contributes its text blocks only', () => {
  const parts = [
    { kind: 'reasoning', text: 'thinking about it' },
    { kind: 'text', text: 'the answer' },
    { kind: 'tool-call', callId: 'c1', name: 'bash', argsRaw: '{}' },
    { kind: 'image', attachment: { id: 'i1' } },
    { type: 'text', text: ' and more' },
  ]
  assert.equal(frameText({ parts }), 'the answer and more')
  assert.equal(frameText({ content: parts }), 'the answer and more')
})

void test('a reasoning block is never prose', () => {
  assert.equal(frameText({ kind: 'reasoning', text: 'hidden' }), '')
  assert.equal(frameText({ parts: [{ kind: 'reasoning', text: 'hidden' }] }), '')
})

void test('an unknown or empty payload drains nothing', () => {
  assert.equal(frameText(undefined), '')
  assert.equal(frameText(null), '')
  assert.equal(frameText(42), '')
  assert.equal(frameText({}), '')
  assert.equal(frameText({ parts: [null, 7, { kind: 'text' }] }), '')
})
