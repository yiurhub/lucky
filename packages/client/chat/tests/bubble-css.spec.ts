/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const css = readFileSync(new URL('../src/bubble.module.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, ' ')

void test('bubble stylesheet avoids offscreen filters and permanent compositor layers', () => {
  assert.ok(!/\bbackdrop-filter\s*:/u.test(css), 'no backdrop-filter on the transparent overlay')
  assert.ok(!/(?<![\w-])filter\s*:/u.test(css), 'no filter declarations')
  assert.ok(!/\bblur\s*\(/u.test(css), 'no blur()')
  assert.ok(!/\bwill-change\s*:/u.test(css), 'no permanently promoted layers')
})

void test('bubble entrance animates compositor properties only', () => {
  const match = /@keyframes\s+bubble-in\s*\{([\s\S]*?)\n\}/u.exec(css)
  assert.ok(match !== null, 'bubble-in keyframes present')
  const props = [...match[1]!.matchAll(/([a-z-]+)\s*:/gu)].map(m => m[1])
  assert.ok(props.length > 0)
  for (const prop of props) {
    assert.ok(prop === 'opacity' || prop === 'transform', `unexpected animated property: ${prop}`)
  }
})

void test('reduced motion cancels the bubble and TTS sweep animations', () => {
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.match(reduced, /\.bubble,/u)
  assert.match(reduced, /\.dots i\s*\{\s*animation:\s*none;/u)
  assert.match(reduced, /\.ttsLiveText\s*\{\s*animation:\s*none;/u)
})
