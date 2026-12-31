/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const css = readFileSync(new URL('../src/loading-indicator.module.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, ' ')

void test('loading indicator animates the compositor transform and honours reduced motion', () => {
  assert.match(css, /@keyframes\s+ui-loading-indicator-spin/u)
  assert.match(css, /animation:\s*ui-loading-indicator-spin\s+[\d.]+s\s+linear\s+infinite/u)
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.spinner\s*\{[\s\S]*?animation:\s*none/u)
  const keyframes = /@keyframes\s+ui-loading-indicator-spin\s*\{([\s\S]*?)\n\}/u.exec(css)
  assert.ok(keyframes !== null)
  const props = [...keyframes[1]!.matchAll(/([a-z-]+)\s*:/gu)].map(m => m[1])
  assert.deepEqual([...new Set(props)], ['transform'])
})
