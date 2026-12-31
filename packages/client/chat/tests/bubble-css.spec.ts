/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const css = readFileSync(new URL('../src/bubble.module.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, ' ')
const thinkCss = readFileSync(new URL('../src/think-row.module.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, ' ')
const source = readFileSync(new URL('../src/bubble.tsx', import.meta.url), 'utf8')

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

void test('reduced motion cancels the bubble, TTS sweep, thinking dots and tool spinner', () => {
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.match(reduced, /\.bubble,/u)
  assert.match(reduced, /\.dots i\s*\{\s*animation:\s*none;/u)
  assert.match(reduced, /\.ttsLiveText\s*\{\s*animation:\s*none;/u)
  assert.match(reduced, /:global\(\.ta-spin\) i\s*\{\s*animation:\s*none;/u)
})

void test('TTS playback sweep wraps only the sounding glyphs and animates', () => {
  const rule = /\.ttsLiveText\s*\{([\s\S]*?)\n\}/u.exec(css)
  assert.ok(rule !== null, '.ttsLiveText rule present')
  assert.match(rule[1]!, /-webkit-background-clip:\s*text/u)
  assert.match(rule[1]!, /background-clip:\s*text/u)
  assert.match(rule[1]!, /animation:\s*[^;]*tts-text-sweep/u)
  assert.match(css, /@keyframes\s+tts-text-sweep\s*\{/u)
})

void test('thinking dots and tool spinner run CSS animations', () => {
  assert.match(css, /\.dots i\s*\{[\s\S]*?animation:\s*dot-wave\s+1\.4s\s+infinite/u)
  assert.match(css, /@keyframes\s+dot-wave\s*\{/u)
  assert.match(css, /:global\(\.ta-spin\) i\s*\{[\s\S]*?animation:\s*ta-spin-pulse\s+960ms\s+linear\s+infinite/u)
  assert.match(css, /@keyframes\s+ta-spin-pulse\s*\{/u)
})

void test('Think row uses DisclosureRow running shimmer instead of a local layout sweep', () => {
  // dsh 0.4 ReasoningRow: the running sweep is TextShimmer, driven by
  // DisclosureRow's `running` prop; the stale left-animated ::after sweep is gone.
  assert.match(source, /<DisclosureRow[\s\S]*?\brunning=\{running\}/u)
  assert.match(source, /data-shimmer-decoration/u)
  assert.match(source, /data-streaming=\{running \|\| undefined\}/u)
  assert.ok(!/@keyframes\s+sweep\b/u.test(thinkCss), 'no local sweep keyframes')
  assert.ok(!/\.row:after\s*\{/u.test(thinkCss), 'no local row ::after sweep')
  assert.ok(!/animation\s*:/u.test(thinkCss), 'no local animation declarations')
  assert.match(thinkCss, /\.summary\[data-streaming\]\s*\{\s*mask-image:/u)
  assert.match(thinkCss, /\.summaryText\s*\{/u)
})
