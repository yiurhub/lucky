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

void test('a notice arriving mid-stream leaves the live turn untouched', () => {
  let s = chatReducer(initialChat, { type: 'ai-start' })
  s = chatReducer(s, { type: 'ai-token', token: 'hel' })
  const msgs = s.messages
  s = chatReducer(s, { type: 'push-notice', id: 'n1', text: 'background done' })
  assert.equal(s.streaming, 'hel')
  assert.equal(s.messages, msgs)
  assert.deepEqual(s.notices, [{ id: 'n1', text: 'background done' }])
  s = chatReducer(s, { type: 'ai-token', token: 'lo' })
  s = chatReducer(s, { type: 'ai-end' })
  assert.equal(s.messages.at(-1)?.text, 'hello')
  assert.deepEqual(s.notices, [{ id: 'n1', text: 'background done' }])
  s = chatReducer(s, { type: 'remove-notice', id: 'n1' })
  assert.deepEqual(s.notices, [])
  assert.equal(chatReducer(s, { type: 'remove-notice', id: 'missing' }), s)
})

void test('notices do not clear a hydrated transcript and reset drops them', () => {
  let s = chatReducer(initialChat, {
    type: 'reset',
    messages: [{ id: 'a1', role: 'ai', text: 'old', createdAt: 0 }],
  })
  assert.equal(s.hydrated, true)
  s = chatReducer(s, { type: 'push-notice', id: 'n1', text: 'notice' })
  assert.equal(s.hydrated, true)
  assert.equal(s.messages.length, 1)
  s = chatReducer(s, { type: 'reset', messages: [] })
  assert.deepEqual(s.notices, [])
})

void test('prose tokens after a committed Think row open a fresh placeholder', () => {
  let s = chatReducer(initialChat, { type: 'ai-start' })
  s = chatReducer(s, { type: 'thinking-token', token: 'plan' })
  s = chatReducer(s, { type: 'thinking-end' })
  assert.deepEqual(s.messages.map(m => m.kind), ['thinking'])
  s = chatReducer(s, { type: 'ai-token', token: 'answer' })
  assert.deepEqual(s.messages.map(m => m.kind), ['thinking', undefined])
  assert.equal(s.streaming, 'answer')
  s = chatReducer(s, { type: 'ai-end' })
  assert.equal(s.messages.at(-1)?.text, 'answer')
})

void test('thinking-clear abandons a live phase without committing it', () => {
  let s = chatReducer(initialChat, { type: 'thinking-token', token: 'half thought' })
  assert.equal(s.thinkingPhase.active, true)
  s = chatReducer(s, { type: 'thinking-clear' })
  assert.equal(s.thinkingPhase.active, false)
  assert.equal(s.messages.length, 0)
  assert.equal(chatReducer(s, { type: 'thinking-clear' }), s)
})

void test('pushing a user message starts a clean round without stale notices', () => {
  let s = chatReducer(initialChat, { type: 'push-notice', id: 'n1', text: 'old notice' })
  s = chatReducer(s, { type: 'push-user', text: 'next' })
  assert.deepEqual(s.notices, [])
})
