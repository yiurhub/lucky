// @vitest-environment jsdom
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { wrapSounding } from '@lucky/chat/tts-sweep.js'

function root(html: string): HTMLElement {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

void test('wraps the sounding sentence inside one text node', () => {
  const el = root('<p>第一句。第二句在这里。</p>')
  assert.equal(wrapSounding(el, '第二句在这里。', 'ttsLiveText'), true)
  assert.equal(el.querySelectorAll('span.ttsLiveText').length, 1)
  assert.equal(el.querySelector('span.ttsLiveText')?.textContent, '第二句在这里。')
  assert.equal(el.textContent, '第一句。第二句在这里。')
})

void test('matches across inline elements by wrapping each text segment in place', () => {
  const el = root('<p>Hello <strong>bold</strong> world!</p>')
  assert.equal(wrapSounding(el, 'Hello bold world!', 'ttsLiveText'), true)
  assert.equal(el.querySelectorAll('span.ttsLiveText').length, 3)
  assert.equal(el.querySelector('strong span.ttsLiveText')?.textContent, 'bold')
  assert.equal(el.textContent, 'Hello bold world!')
})

void test('compares whitespace collapsed (markdown line breaks and runs)', () => {
  const el = root('<p>first line\nsecond   line</p>')
  assert.equal(wrapSounding(el, 'line second line', 'ttsLiveText'), true)
  assert.equal(el.querySelector('span.ttsLiveText')?.textContent, 'line\nsecond   line')
})

void test('uses the last occurrence for repeated sentences and ignores misses', () => {
  const el = root('<p>好的。别的。好的。</p>')
  assert.equal(wrapSounding(el, '好的。', 'ttsLiveText'), true)
  const spans = el.querySelectorAll('span.ttsLiveText')
  assert.equal(spans.length, 1)
  assert.equal(spans[0]?.previousSibling?.textContent, '好的。别的。')
  assert.equal(wrapSounding(root('<p>text</p>'), 'missing', 'ttsLiveText'), false)
  assert.equal(wrapSounding(root('<p>text</p>'), '   ', 'ttsLiveText'), false)
})
