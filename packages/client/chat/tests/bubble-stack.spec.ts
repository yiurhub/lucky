// @vitest-environment jsdom
/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { chatReducer, initialChat, type ChatAction, type ChatState } from '@lucky/client-runtime/stores/index.js'
import { bubbleIsSpeaking, deriveBubbleStack, type BubbleSpeechMeta } from '@lucky/chat/bubble-stack.js'

function reduce(...actions: ChatAction[]): ChatState {
  return actions.reduce(chatReducer, initialChat)
}

function lastAIId(state: ChatState): string {
  const last = state.messages.at(-1)
  assert.ok(last && last.role === 'ai')
  return last.id
}

function metaFor(state: ChatState, base = 0, speak = true): Map<string, BubbleSpeechMeta> {
  return new Map([[lastAIId(state), { base, speak }]])
}

void test('pending turn shows the loading placeholder; live thinking or tool activity supersedes it', () => {
  const pending = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([['a1', { base: 0, speak: true }]])
  const waiting = deriveBubbleStack(pending, null, true, meta)
  assert.equal(waiting.length, 1)
  assert.equal(waiting[0]?.text, '')
  assert.deepEqual(waiting[0]?.speech, { revealTo: 0, current: null })

  const thinking = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
  )
  const thinkingStack = deriveBubbleStack(thinking, null, true, meta)
  assert.deepEqual(thinkingStack.map(b => b.kind), ['thinking'])
  assert.equal(thinkingStack[0]?.running, true)

  const toolTurn = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
    { type: 'tool-start', toolName: 'read', toolCallId: 'c1' },
  )
  const toolStack = deriveBubbleStack(toolTurn, null, true, meta)
  assert.ok(toolStack.some(b => b.kind === 'tool'))
  assert.ok(toolStack.some(b => b.kind === 'thinking'))
  assert.ok(!toolStack.some(b => b.kind === undefined && b.text === ''))
})

void test('streaming prose keeps the placeholder bubble and paints the merged text', () => {
  const streaming = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
    { type: 'tool-start', toolName: 'read', toolCallId: 'c1' },
    { type: 'tool-end', toolName: 'read', toolCallId: 'c1' },
    { type: 'ai-start', id: 'b1' },
    { type: 'ai-token', token: 'Hello ' },
    { type: 'ai-token', token: 'world.' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([['b1', { base: 0, speak: true }]])
  const prose = deriveBubbleStack(streaming, { revealTo: 5, current: 'Hello' }, true, meta)
  const live = prose.at(-1)
  assert.equal(live?.kind, undefined)
  assert.equal(live?.text, 'Hello world.')
  assert.deepEqual(live?.speech, { revealTo: 5, current: 'Hello' })

  // Once speech ends the reveal field drops so the full reply paints.
  const done = deriveBubbleStack(streaming, null, false, meta)
  assert.equal(done.at(-1)?.speech, undefined)

  // Without speech metadata (TTS off / hydrated transcript) the prose is plain.
  const plain = deriveBubbleStack(streaming, null, true, new Map())
  assert.equal(plain.at(-1)?.speech, undefined)
})

void test('a speaking prose bubble holds the stage and queues the next prose bubble', () => {
  const first = 'First sentence.'
  const state = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'ai-token', token: first },
    { type: 'ai-bubble-end' },
    { type: 'ai-start', id: 'b1' },
    { type: 'ai-token', token: 'Second reply.' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([
    ['a1', { base: 0, speak: true }],
    ['b1', { base: first.length, speak: true }],
  ])

  // A is still revealing / awaiting speech: B stays queued behind it.
  const early = deriveBubbleStack(state, { revealTo: 5, current: 'First' }, true, meta)
  assert.deepEqual(early.map(b => b.id), ['a1'])
  assert.equal(early[0]?.text, first)
  assert.deepEqual(early[0]?.speech, { revealTo: 5, current: 'First' })
  assert.equal(bubbleIsSpeaking(early[0]!), true)

  // A's final segment has finished revealing but is still sounding: held.
  const soundingLast = deriveBubbleStack(state, { revealTo: first.length, current: first }, true, meta)
  assert.deepEqual(soundingLast.map(b => b.id), ['a1'])
  assert.deepEqual(soundingLast[0]?.speech, { revealTo: first.length, current: first })
  assert.equal(bubbleIsSpeaking(soundingLast[0]!), true)

  // Audio finished: A is no longer speaking, B appears immediately.
  const released = deriveBubbleStack(state, { revealTo: first.length, current: null }, true, meta)
  assert.deepEqual(released.map(b => b.id), ['a1', 'b1'])
  assert.equal(bubbleIsSpeaking(released[0]!), false)
  assert.deepEqual(released[0]?.speech, { revealTo: first.length, current: null })
  assert.deepEqual(released[1]?.speech, { revealTo: 0, current: null })

  // B now sounds from its own raw base; A's highlight no longer follows it.
  const second = deriveBubbleStack(state, { revealTo: first.length + 6, current: 'Second' }, true, meta)
  assert.deepEqual(second.map(b => b.id), ['a1', 'b1'])
  assert.deepEqual(second[0]?.speech, { revealTo: first.length, current: null })
  assert.deepEqual(second[1]?.speech, { revealTo: 6, current: 'Second' })

  // TTS off: both bubbles render under the original logic, no speech fields.
  const off = deriveBubbleStack({ ...state, ttsEnabled: false }, { revealTo: 5, current: 'First' }, true, meta)
  assert.deepEqual(off.map(b => b.id), ['a1', 'b1'])
  assert.equal(off[0]?.speech, undefined)
  assert.equal(off[1]?.speech, undefined)
})

void test('peer streams supersede the empty placeholder and tool rows stay capped', () => {
  const actions: ChatAction[] = [
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'peer-start', agent: 'peer-a' },
    { type: 'peer-token', agent: 'peer-a', token: 'working' },
  ]
  const state = reduce(...actions)
  const stack = deriveBubbleStack(state, null, true, new Map())
  assert.ok(stack.some(b => b.id === 'peer:peer-a'))
  assert.ok(!stack.some(b => b.kind === undefined && b.text === ''))

  const tools: ChatAction[] = [{ type: 'push-user', text: 'hi' }, { type: 'ai-start', id: 'a1' }]
  for (let i = 0; i < 5; i++) {
    tools.push({ type: 'tool-start', toolName: `t${i}`, toolCallId: `c${i}` })
  }
  const toolStack = deriveBubbleStack(reduce(...tools), null, true, new Map())
  const toolRows = toolStack.filter(b => b.kind === 'tool')
  assert.equal(toolRows.length, 3)
  assert.ok(!toolStack.some(b => b.kind === undefined && b.text === ''))
})

void test('a reasoning turn keeps speech synced on the prose bubble', () => {
  const state = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
    { type: 'ai-token', token: 'Hello world.' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([['a1', { base: 0, speak: true }]])
  const stack = deriveBubbleStack(state, { revealTo: 6, current: 'Hello' }, true, meta)
  const prose = stack.at(-1)
  assert.equal(prose?.id, 'a1')
  assert.equal(prose?.text, 'Hello world.')
  assert.deepEqual(prose?.speech, { revealTo: 6, current: 'Hello' })
})

void test('peer and notice rows pass a speaking prose bubble untouched', () => {
  const first = 'First sentence.'
  const state = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'ai-token', token: first },
    { type: 'peer-start', agent: 'peer-a' },
    { type: 'peer-token', agent: 'peer-a', token: 'working' },
    { type: 'push-notice', id: 'n1', text: 'cron done' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([['a1', { base: 0, speak: true }]])
  const stack = deriveBubbleStack(state, { revealTo: 5, current: 'First' }, true, meta)
  assert.deepEqual(stack.map(b => b.id), ['peer:peer-a', 'n1', 'a1'])
  assert.equal(stack.at(-1)?.speech?.current, 'First')
  assert.equal(stack[1]?.kind, 'notice')
})

void test('a hydrated transcript shows notices only', () => {
  let state = reduce(
    { type: 'push-user', text: 'old' },
    { type: 'ai-start', id: 'a1' },
    { type: 'ai-token', token: 'old reply' },
    { type: 'ai-end' },
  )
  state = { ...state, hydrated: true, notices: [{ id: 'n1', text: 'task done' }] }
  const stack = deriveBubbleStack(state, null, false, new Map())
  assert.deepEqual(stack.map(b => b.id), ['n1'])
  assert.equal(stack[0]?.kind, 'notice')
})

void test('display cap applies to Think/tool rows only; prose is never evicted', () => {
  const state = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start', id: 'a1' },
    { type: 'ai-token', token: 'Hello world.' },
    { type: 'ai-bubble-end' },
    { type: 'tool-start', toolName: 'read', toolCallId: 'k1' },
    { type: 'tool-start', toolName: 'grep', toolCallId: 'k2' },
    { type: 'tool-start', toolName: 'edit', toolCallId: 'k3' },
  )
  const meta = new Map<string, BubbleSpeechMeta>([['a1', { base: 0, speak: true }]])
  const toolIds = state.messages.filter(m => m.kind === 'tool').map(m => m.id)
  // TTS midway through the prose bubble: the prose stays on the stack along
  // with the (capped) newest rows; it is never squeezed out by the row count.
  const speaking = deriveBubbleStack(state, { revealTo: 5, current: 'Hello' }, true, meta)
  // The sounding prose bubble is the primary (last = newest) bubble even though
  // the tool rows are newer chronologically.
  assert.deepEqual(speaking.map(b => b.id), [...toolIds, 'a1'])
  assert.equal(speaking.at(-1)?.id, 'a1')
  // Once the voice drains, the prose bubble still stays (no cap eviction).
  const done = deriveBubbleStack(state, { revealTo: 12, current: null }, true, meta)
  assert.ok(done.some(b => b.id === 'a1'))
})

void test('multi-part turn keeps every part in the store and queues prose behind the sounding part', () => {
  // A turn shaped like a tool loop: four steps, each reasoning + prose (+ tool on the first three).
  let state = reduce({ type: 'push-user', text: 'run four steps' })
  const meta = new Map<string, BubbleSpeechMeta>()
  const ids = ['a1', 'a2', 'a3', 'a4']
  const texts = ['part one.', 'part two.', 'part three.', 'part four.']
  let base = 0
  ids.forEach((id, i) => {
    state = chatReducer(state, { type: 'thinking-start', label: 'Thinking' })
    state = chatReducer(state, { type: 'thinking-token', token: `think ${i}` })
    state = chatReducer(state, { type: 'ai-start', id })
    meta.set(id, { base, speak: true })
    state = chatReducer(state, { type: 'ai-token', token: texts[i] ?? '' })
    state = chatReducer(state, { type: 'ai-bubble-end' })
    base += (texts[i] ?? '').length
    if (i < 3) state = chatReducer(state, { type: 'tool-start', toolName: 'pwsh', toolCallId: `k${i}` })
  })
  // The store never trims the live round: user anchor + every part is present.
  assert.equal(state.messages[0]?.role, 'user')
  for (const id of ids) assert.ok(state.messages.some(m => m.id === id), `missing ${id}`)
  // While part one sounds, later prose parts stay queued (hidden); part one stays visible.
  const speakingFirst = deriveBubbleStack(state, { revealTo: 4, current: 'part' }, true, meta)
  assert.equal(speakingFirst.at(-1)?.id, 'a1')
  assert.ok(speakingFirst.some(b => b.id === 'a1'))
  assert.ok(!speakingFirst.some(b => b.id === 'a2'))
  assert.ok(!speakingFirst.some(b => b.id === 'a3'))
  assert.ok(!speakingFirst.some(b => b.id === 'a4'))
  // Voice reaches part two: part two is released, part one's speech is done.
  const partTwoBase = (texts[0] ?? '').length
  const speakingSecond = deriveBubbleStack(state, { revealTo: partTwoBase + 4, current: 'part' }, true, meta)
  assert.equal(speakingSecond.at(-1)?.id, 'a2')
  assert.ok(speakingSecond.some(b => b.id === 'a2'))
  assert.ok(!speakingSecond.some(b => b.id === 'a3'))
  assert.ok(speakingSecond.some(b => b.id === 'a1'))
  // All rows together run past the row cap; the Think rows are capped, no prose is dropped.
  const thinkRows = speakingSecond.filter(b => b.kind === 'thinking')
  assert.ok(thinkRows.length <= 3)
  assert.ok(speakingSecond.filter(b => b.kind === undefined).length >= 2)
  // Voice drained: every part is visible (queued parts release once speech ends).
  const drained = deriveBubbleStack(state, null, false, meta)
  for (const id of ids) assert.ok(drained.some(b => b.id === id), `drained missing ${id}`)
})
