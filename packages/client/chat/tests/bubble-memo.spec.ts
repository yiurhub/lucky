/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  areBubblePropsEqual,
  sameBubbleMessage,
  type BubbleMessage,
} from '@lucky/chat/bubble.js'

const base: BubbleMessage = { id: 'm1', text: 'hello' }

void test('settled bubble messages compare by painted fields, not object identity', () => {
  assert.ok(sameBubbleMessage(base, { ...base }))
  assert.ok(!sameBubbleMessage(base, { ...base, text: 'hello!' }))
  assert.ok(!sameBubbleMessage(base, { ...base, kind: 'tool' }))
  assert.ok(!sameBubbleMessage(base, { ...base, speech: { revealTo: 1, current: 'h' } }))
  const speaking: BubbleMessage = { ...base, speech: { revealTo: 1, current: 'h' } }
  assert.ok(sameBubbleMessage(speaking, { ...base, speech: { revealTo: 1, current: 'h' } }))
  assert.ok(!sameBubbleMessage(speaking, { ...base, speech: { revealTo: 2, current: 'h' } }))
  assert.ok(!sameBubbleMessage(speaking, { ...base }))
  assert.ok(!sameBubbleMessage(base, { ...base, streaming: true }))
})

void test('bubble props comparator skips unchanged settled bubbles', () => {
  const props = { msg: base, indexFromNewest: 1, fading: false, trailSide: 'left' as const }
  assert.ok(areBubblePropsEqual(props, { ...props, msg: { ...base } }))
  assert.ok(!areBubblePropsEqual(props, { ...props, msg: { ...base, text: 'changed' } }))
  assert.ok(!areBubblePropsEqual(props, { ...props, fading: true }))
  assert.ok(!areBubblePropsEqual(props, { ...props, indexFromNewest: 0 }))
  assert.ok(!areBubblePropsEqual(props, { ...props, trailSide: 'right' }))
})
