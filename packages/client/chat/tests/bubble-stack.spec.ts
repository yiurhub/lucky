/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { buildBubbleStack, type BubbleStackInput } from '@lucky/chat/bubble-stack.js'
import type { ChatMessage } from '@lucky/client-runtime/core/types.js'

function input(overrides: Partial<BubbleStackInput> = {}): BubbleStackInput {
  return {
    messages: [],
    streaming: '',
    peerStreaming: {},
    thinkingPhase: { active: false, label: '', text: '', id: '' },
    notices: [],
    hydrated: false,
    ttsEnabled: false,
    autoPlayTTS: false,
    speech: null,
    speechActive: false,
    speechBase: 0,
    ...overrides,
  }
}

function msg(id: string, partial: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: 'ai', text: '', createdAt: 0, ...partial }
}

void test('only the last prose bubble absorbs the live stream', () => {
  const stack = buildBubbleStack(input({
    messages: [
      { id: 'u1', role: 'user', text: 'hi', createdAt: 0 },
      msg('m1', { text: 'done' }),
      msg('t1', { kind: 'tool', anime: '<i>tool</i>' }),
      msg('m2'),
    ],
    streaming: 'stream',
  }))
  assert.deepEqual(stack.map(b => [b.id, b.text]), [
    ['m1', 'done'],
    ['t1', ''],
    ['m2', 'stream'],
  ])

  // A kind-less animated HTML bubble is not a prose target either.
  const withAnime = buildBubbleStack(input({
    messages: [msg('m1', { text: 'done' }), msg('card', { anime: '<i>card</i>' })],
    streaming: 'more',
  }))
  assert.deepEqual(withAnime.map(b => [b.id, b.text]), [
    ['m1', 'donemore'],
    ['card', ''],
  ])
})

void test('speech reveal is sliced relative to speechBase for the last prose bubble only', () => {
  const stack = buildBubbleStack(input({
    messages: [
      msg('m1', { text: 'earlier reply' }),
      msg('m2', { text: 'current reply' }),
    ],
    ttsEnabled: true,
    autoPlayTTS: true,
    speech: { revealTo: 25, current: 'current' },
    speechActive: true,
    speechBase: 15,
  }))
  assert.equal(stack[0]?.speech, undefined)
  assert.deepEqual(stack[1]?.speech, { revealTo: 10, current: 'current' })
})

void test('speech reveal clamps at zero and drops when TTS is off or inactive', () => {
  const off = buildBubbleStack(input({
    messages: [msg('m1', { text: 'x' })],
    speech: { revealTo: 5, current: 'x' },
    speechActive: true,
    speechBase: 10,
  }))
  assert.equal(off[0]?.speech, undefined)

  const clamped = buildBubbleStack(input({
    messages: [msg('m1', { text: 'x' })],
    ttsEnabled: true,
    autoPlayTTS: true,
    speech: null,
    speechActive: true,
    speechBase: 10,
  }))
  assert.deepEqual(clamped[0]?.speech, { revealTo: 0, current: null })
})

void test('live reasoning is the newest bubble and supersedes the empty prose placeholder', () => {
  const stack = buildBubbleStack(input({
    messages: [msg('placeholder')],
    thinkingPhase: { active: true, label: 'Thinking', text: 'step one', id: 'think-1' },
  }))
  assert.deepEqual(stack.map(b => [b.id, b.kind, b.running]), [['think-1', 'thinking', true]])
  assert.equal(stack[0]?.think, 'step one')

  const committed = buildBubbleStack(input({
    messages: [
      msg('think-1', { kind: 'thinking', think: 'step one' }),
      msg('reply'),
    ],
    streaming: 'hi',
  }))
  assert.deepEqual(committed.map(b => [b.id, b.kind, b.text]), [
    ['think-1', 'thinking', ''],
    ['reply', undefined, 'hi'],
  ])
})

void test('whitespace-only reasoning renders nothing', () => {
  const stack = buildBubbleStack(input({
    messages: [msg('placeholder')],
    thinkingPhase: { active: true, label: 'Thinking', text: '   \n', id: 'think-1' },
  }))
  assert.deepEqual(stack.map(b => b.id), ['placeholder'])
})

void test('one-shot notices are separate bubbles that never absorb the stream', () => {
  const stack = buildBubbleStack(input({
    messages: [msg('m1')],
    streaming: 'main text',
    notices: [{ id: 'n1', text: 'cron done' }],
  }))
  assert.deepEqual(stack.map(b => [b.id, b.kind, b.text]), [
    ['m1', undefined, 'main text'],
    ['n1', 'notice', 'cron done'],
  ])
})

void test('a hydrated transcript is hidden while notices still surface', () => {
  const stack = buildBubbleStack(input({
    messages: [
      { id: 'u1', role: 'user', text: 'q', createdAt: 0 },
      msg('a1', { text: 'old reply' }),
    ],
    hydrated: true,
    notices: [{ id: 'n1', text: 'notice' }],
  }))
  assert.deepEqual(stack.map(b => b.id), ['n1'])
})

void test('peer bubbles append after home bubbles and the tool cap keeps newest rows', () => {
  const tools = Array.from({ length: 4 }, (_, i) => msg(`t${i}`, { kind: 'tool', anime: `<i>${i}</i>` }))
  const stack = buildBubbleStack(input({
    messages: [msg('m1', { text: 'reply' }), ...tools],
    peerStreaming: { peerA: 'working', peerB: '' },
  }))
  assert.deepEqual(stack.map(b => b.id), ['m1', 't1', 't2', 't3', 'peer:peerA'])
  assert.equal(stack.at(-1)?.text, '@peerA — working')
})
