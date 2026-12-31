// Self-check for speech sentinel placement in markdown source.
/// <reference types="node" />
import { test } from 'vitest'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { markSounding, SPEECH_OPEN, SPEECH_CLOSE } from '@lucky/chat/speech-mark.js'

const md = new MarkdownIt({ html: false, breaks: true, linkify: false, typographer: true })
const mark = (src: string, start: number, end: number): string => md.render(markSounding(src, start, end))

void test('second paragraph keeps the span inside its own paragraph', () => {
  const src = '第一句。\n\n第二句话在这里。'
  const start = src.indexOf('第二句')
  const html = mark(src, start, src.length)
  assert.match(html, new RegExp(`<p>${SPEECH_OPEN}第二句话在这里。${SPEECH_CLOSE}</p>`))
})

void test('headings, list items and blockquotes keep their block markers', () => {
  const heading = '## 标题一'
  const headingHtml = mark(heading, 0, heading.length)
  assert.match(headingHtml, new RegExp(`<h2>${SPEECH_OPEN}标题一${SPEECH_CLOSE}</h2>`))

  const item = '- **加粗** 和后文'
  const itemHtml = mark(item, 0, item.length)
  assert.match(itemHtml, new RegExp(`<li>${SPEECH_OPEN}<strong>加粗</strong> 和后文${SPEECH_CLOSE}</li>`))

  const quote = '> 引用一句'
  const quoteHtml = mark(quote, 0, quote.length)
  assert.match(quoteHtml, new RegExp(`<blockquote>\\n<p>${SPEECH_OPEN}引用一句${SPEECH_CLOSE}</p>`))
})

void test('table rows keep the table and wrap the sounding cells', () => {
  const src = '| 档位 | 价格 |\n|---|---|\n| 普通 | $0.12 |'
  const start = src.indexOf('\n| 普通') + 1
  const html = mark(src, start, src.length)
  assert.match(html, /<table>/)
  assert.match(html, new RegExp(`<td>${SPEECH_OPEN}普通${SPEECH_CLOSE}</td>`))
  assert.match(html, new RegExp(`<td>${SPEECH_OPEN}\\$0\\.12${SPEECH_CLOSE}</td>`))
})

void test('mid-paragraph ranges wrap only the sliced words', () => {
  const src = '第一句话。第二句话。'
  const start = src.indexOf('第二句')
  const html = mark(src, start, start + 5)
  assert.match(html, new RegExp(`<p>第一句话。${SPEECH_OPEN}第二句话。${SPEECH_CLOSE}</p>`))
})

void test('fenced code blocks survive sentinel marking and still render as code', () => {
  const src = 'Here is code:\n\n```js\nconsole.log(1)\n```\n\nDone.'
  const marked = markSounding(src, 0, src.length)
  assert.ok(!marked.split('\n').some(line => line.startsWith(SPEECH_OPEN) && line.includes('```')))
  const html = md.render(marked)
  assert.match(html, /<pre><code class="language-js">/)
  assert.match(html, /console\.log\(1\)/)
  assert.match(html, /<p>.*Done\./)
  // Fence delimiters stay verbatim so markdown-it never escapes them into text.
  const fenceLines = marked.split('\n').filter(line => line.includes('```'))
  assert.deepEqual(fenceLines, ['```js', '```'])
})
