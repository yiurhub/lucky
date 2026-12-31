// @vitest-environment jsdom
/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { chatReducer, initialChat, type ChatAction, type ChatState } from '@lucky/client-runtime/stores/index.js'
import { deriveBubbleStack } from '@lucky/chat/bubble-stack.js'

function reduce(...actions: ChatAction[]): ChatState {
  return actions.reduce(chatReducer, initialChat)
}

void test('pending turn shows the loading placeholder; live thinking or tool activity supersedes it', () => {
  const pending = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start' },
  )
  const waiting = deriveBubbleStack(pending, null, true, 0)
  assert.equal(waiting.length, 1)
  assert.equal(waiting[0]?.text, '')
  assert.deepEqual(waiting[0]?.speech, { revealTo: 0, current: null })

  const thinking = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
  )
  const thinkingStack = deriveBubbleStack(thinking, null, true, 0)
  assert.deepEqual(thinkingStack.map(b => b.kind), ['thinking'])
  assert.equal(thinkingStack[0]?.running, true)

  const toolTurn = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
    { type: 'tool-start', toolName: 'read', toolCallId: 'c1' },
  )
  const toolStack = deriveBubbleStack(toolTurn, null, true, 0)
  assert.ok(toolStack.some(b => b.kind === 'tool'))
  assert.ok(toolStack.some(b => b.kind === 'thinking'))
  assert.ok(!toolStack.some(b => b.kind === undefined && b.text === ''))
})

void test('streaming prose keeps the placeholder bubble and paints the merged text', () => {
  const streaming = reduce(
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start' },
    { type: 'thinking-start', label: 'Thinking' },
    { type: 'thinking-token', token: 'hmm' },
    { type: 'tool-start', toolName: 'read', toolCallId: 'c1' },
    { type: 'tool-end', toolName: 'read', toolCallId: 'c1' },
    { type: 'ai-start' },
    { type: 'ai-token', token: 'Hello ' },
    { type: 'ai-token', token: 'world.' },
  )
  const prose = deriveBubbleStack(streaming, { revealTo: 5, current: 'Hello' }, true, 0)
  const live = prose.at(-1)
  assert.equal(live?.kind, undefined)
  assert.equal(live?.text, 'Hello world.')
  assert.deepEqual(live?.speech, { revealTo: 5, current: 'Hello' })

  // Once speech ends the reveal field drops so the full reply paints.
  const done = deriveBubbleStack(streaming, null, false, 0)
  assert.equal(done.at(-1)?.speech, undefined)
})

void test('peer streams supersede the empty placeholder and tool rows stay capped', () => {
  const actions: ChatAction[] = [
    { type: 'push-user', text: 'hi' },
    { type: 'ai-start' },
    { type: 'peer-start', agent: 'peer-a' },
    { type: 'peer-token', agent: 'peer-a', token: 'working' },
  ]
  const state = reduce(...actions)
  const stack = deriveBubbleStack(state, null, true, 0)
  assert.ok(stack.some(b => b.id === 'peer:peer-a'))
  assert.ok(!stack.some(b => b.kind === undefined && b.text === ''))

  const tools: ChatAction[] = [{ type: 'push-user', text: 'hi' }, { type: 'ai-start' }]
  for (let i = 0; i < 5; i++) {
    tools.push({ type: 'tool-start', toolName: `t${i}`, toolCallId: `c${i}` })
  }
  const toolStack = deriveBubbleStack(reduce(...tools), null, true, 0)
  const toolRows = toolStack.filter(b => b.kind === 'tool')
  assert.equal(toolRows.length, 3)
  assert.ok(!toolStack.some(b => b.kind === undefined && b.text === ''))
})
