/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { chatReducer, initialChat } from '@lucky/client-runtime/stores/chat-store.js'

void test('streaming tokens keep the messages array stable and commit on end', () => {
  let s = chatReducer(initialChat, { type: 'ai-start' })
  const msgs = s.messages
  s = chatReducer(s, { type: 'ai-token', token: 'hel' })
  s = chatReducer(s, { type: 'ai-token', token: 'lo' })
  assert.equal(s.messages, msgs, 'token commits must not clone the message list')
  assert.equal(s.streaming, 'hello')
  s = chatReducer(s, { type: 'ai-end' })
  assert.equal(s.messages.at(-1)?.text, 'hello')
  assert.equal(s.streaming, '')
  assert.equal(s.sending, false)
})

void test('empty token actions are no-ops on live state', () => {
  assert.equal(chatReducer(initialChat, { type: 'ai-token', token: '' }), initialChat)
  assert.equal(chatReducer(initialChat, { type: 'thinking-token', token: '' }), initialChat)
})

void test('reset clears tool bubble tracking and marks the transcript hydrated', () => {
  let s = chatReducer(initialChat, { type: 'tool-start', toolName: 'bash', toolCallId: 'c1' })
  assert.ok(s.toolBubbles.c1)
  s = chatReducer(s, { type: 'reset', messages: [] })
  assert.deepEqual(s.toolBubbles, {})
  assert.equal(s.hydrated, true)
  s = chatReducer(s, { type: 'push-user', text: 'hi' })
  assert.equal(s.hydrated, false)
})

void test('reasoning deltas accumulate and commit ahead of the first prose token', () => {
  let s = chatReducer(initialChat, { type: 'thinking-token', token: 'rea' })
  s = chatReducer(s, { type: 'thinking-token', token: 'son' })
  assert.equal(s.thinkingPhase.active, true)
  assert.equal(s.thinkingPhase.text, 'reason')
  s = chatReducer(s, { type: 'ai-token', token: 'answer' })
  assert.equal(s.thinkingPhase.active, false)
  assert.deepEqual(s.messages.map(m => m.kind), ['thinking', undefined])
  assert.equal(s.messages[0]?.think, 'reason')
  assert.equal(s.streaming, 'answer')
})

void test('a committed reasoning phase leaves the prose placeholder and its id in place', () => {
  let s = chatReducer(initialChat, { type: 'push-user', text: 'hi' })
  s = chatReducer(s, { type: 'ai-start', id: 'a1' })
  s = chatReducer(s, { type: 'thinking-start', label: 'Thinking' })
  s = chatReducer(s, { type: 'thinking-token', token: 'reason' })
  s = chatReducer(s, { type: 'ai-token', token: 'answer' })
  assert.deepEqual(s.messages.map(m => m.kind), [undefined, 'thinking', undefined])
  assert.equal(s.messages.at(-1)?.id, 'a1', 'the prose placeholder keeps the ai-start row id')
  assert.equal(s.messages.at(-1)?.text, '')
  assert.equal(s.streaming, 'answer')
  assert.equal(s.thinkingPhase.active, false)
  s = chatReducer(s, { type: 'ai-end' })
  assert.equal(s.messages.at(-1)?.id, 'a1')
  assert.equal(s.messages.at(-1)?.text, 'answer')
})

void test('thinking-end before prose keeps the placeholder for the streamed reply', () => {
  let s = chatReducer(initialChat, { type: 'push-user', text: 'hi' })
  s = chatReducer(s, { type: 'ai-start', id: 'a1' })
  s = chatReducer(s, { type: 'thinking-token', token: 'reason' })
  s = chatReducer(s, { type: 'thinking-end' })
  assert.deepEqual(s.messages.map(m => m.kind), [undefined, 'thinking', undefined])
  assert.equal(s.messages.at(-1)?.id, 'a1')
  s = chatReducer(s, { type: 'ai-token', token: 'answer' })
  assert.equal(s.messages.at(-1)?.id, 'a1')
  assert.equal(s.messages.at(-1)?.text, '')
  s = chatReducer(s, { type: 'ai-end' })
  assert.equal(s.messages.at(-1)?.id, 'a1')
  assert.equal(s.messages.at(-1)?.text, 'answer')
})

void test('notices stay out of messages and clear when a new round starts', () => {
  let s = chatReducer(initialChat, { type: 'push-notice', id: 'n1', text: 'cron done' })
  assert.equal(s.messages.length, 0)
  assert.deepEqual(s.notices, [{ id: 'n1', text: 'cron done' }])
  s = chatReducer(s, { type: 'remove-notice', id: 'n1' })
  assert.deepEqual(s.notices, [])
  s = chatReducer(s, { type: 'push-notice', id: 'n2', text: 'task done' })
  s = chatReducer(s, { type: 'push-user', text: 'next' })
  assert.deepEqual(s.notices, [])
})

void test('history trimming never drops rows of the live multi-step round', () => {
  let s = chatReducer(initialChat, {
    type: 'reset',
    messages: [
      { id: 'h1', role: 'user', text: 'old', createdAt: 0 },
      { id: 'h2', role: 'ai', text: 'old reply', createdAt: 0 },
    ],
  })
  s = chatReducer(s, { type: 'push-user', text: 'run' })
  for (let i = 0; i < 4; i++) {
    s = chatReducer(s, { type: 'thinking-start', label: 'Thinking' })
    s = chatReducer(s, { type: 'thinking-token', token: `t${i}` })
    s = chatReducer(s, { type: 'ai-start', id: `a${i}` })
    s = chatReducer(s, { type: 'ai-token', token: `part ${i}.` })
    s = chatReducer(s, { type: 'ai-bubble-end' })
    if (i < 3) s = chatReducer(s, { type: 'tool-start', toolName: 'pwsh', toolCallId: `k${i}` })
  }
  assert.equal(s.messages[0]?.role, 'user')
  assert.equal(s.messages[0]?.text, 'run')
  for (let i = 0; i < 4; i++) assert.ok(s.messages.some(m => m.id === `a${i}`), `missing a${i}`)
  assert.ok(!s.messages.some(m => m.id === 'h1' || m.id === 'h2'))
})
