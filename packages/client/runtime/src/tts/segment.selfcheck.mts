// Self-check for streaming speech segmentation (pure module, no browser).
/// <reference types="node" />
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanSpeech, sliceSpeech } from './segment.js'

void test('a sentence streams out before its following sentence arrives', () => {
  assert.deepEqual(sliceSpeech('你好。世界', 2), { complete: ['你好。'], remainder: '世界' })
})

void test('a short opener stays attached to the sentence after it', () => {
  assert.deepEqual(sliceSpeech('好。第二句话', 6), { complete: [], remainder: '好。第二句话' })
  assert.deepEqual(sliceSpeech('好。第二句话。', 6), { complete: ['好。第二句话。'], remainder: '' })
})

void test('newlines always split and preserve every raw character', () => {
  const input = '第一行\n第二行'
  const { complete, remainder } = sliceSpeech(input, 2)
  assert.deepEqual(complete, ['第一行\n'])
  assert.equal(complete.join('') + remainder, input)
})

void test('markdown noise is not spoken', () => {
  assert.equal(cleanSpeech('**粗体** [链接](https://x.test) `code`'), '粗体 链接 code')
  assert.equal(cleanSpeech('```js\nconst x = 1\n```'), '')
  assert.equal(cleanSpeech('| a | b |\n|---|---|\n| 1 | 2 |'), 'a b 1 2')
})
