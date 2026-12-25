// Self-check for speech text helpers used by the TTS queue.
/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { splitSegments } from '@lucky/client-runtime/tts/segment.js'

const speak = (text: string, final = true): string[] => splitSegments(text, 1, final).parts.map(p => p.text).filter(Boolean)

void test('markdown syntax is not spoken', () => {
  assert.deepEqual(speak('**粗体** [链接](https://x.test) `code`'), ['粗体 链接 code'])
  assert.deepEqual(speak('```js\nconst x = 1\n```'), [])
  assert.deepEqual(speak('| a | b |\n|---|---|\n| 1 | 2 |'), ['a b 1 2'])
})

void test('rendered prose keeps displayed words and drops code blocks', () => {
  assert.deepEqual(speak('# 标题\n\n内容 **重要**。'), ['标题', '内容 重要。'])
  assert.deepEqual(speak('![图](a.png) 文字'), ['文字'])
})

void test('sentence-splitter keeps abbreviations intact and streams the tail', () => {
  assert.deepEqual(speak('Dr. Smith went home. He slept.'), ['Dr. Smith went home.', 'He slept.'])
  const partial = splitSegments('你好。世界', 1, false)
  assert.deepEqual({ parts: partial.parts.map(p => p.text), consumed: partial.consumed }, { parts: ['你好。'], consumed: 3 })
  assert.deepEqual(speak('你好。世界！'), ['你好。', '世界！'])
})

void test('code fences stay silent as one raw part and never split the next sentence', () => {
  const { parts } = splitSegments('```js\nconst x = 1\n```\n下一句。', 1, false)
  assert.equal(parts[0]?.text, '')
  assert.equal(parts.at(-1)?.text, '下一句。')
  assert.equal(parts.map(p => p.raw).join(''), '```js\nconst x = 1\n```\n下一句。')
  // An unclosed fence is held while more tokens are still arriving.
  assert.deepEqual(splitSegments('```js\nconst a = 1;', 1, false), { parts: [], consumed: 0 })
})

void test('emphasis markers do not split sentences', () => {
  const { parts, consumed } = splitSegments('**第一句。** 第二句。', 1, true)
  assert.deepEqual(parts.map(p => p.text), ['第一句。', '第二句。'])
  assert.equal(consumed, 13)
})

void test('short pieces merge until minLength, raw slices stay contiguous', () => {
  const merged = splitSegments('好。第二句话。', 6, true)
  assert.deepEqual(merged.parts.map(p => p.text), ['好。 第二句话。'])
  assert.equal(merged.consumed, 7)
  assert.deepEqual(splitSegments('好。第二句话', 6, false), { parts: [], consumed: 0 })
})
