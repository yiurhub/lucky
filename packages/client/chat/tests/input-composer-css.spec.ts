// Stylesheet contract for the pet composer (dsh's corner-shape.css applies a
// global superellipse, so full-round pills need their circular arc back).
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const css = readFileSync(new URL('../src/input.module.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, ' ')

/** Declarations of every rule whose selector list clamps this exact selector. */
function declarations(selector: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const [, selectors = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!selectors.split(',').some(part => part.trim() === selector)) continue
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim())
    }
  }
  return found
}

const value = (selector: string, property: string): string | undefined =>
  declarations(selector).get(property)

test('pet input pill is centered by layout and keeps true-round corners', () => {
  const wrap = declarations('.wrap')
  assert.equal(wrap.get('border-radius'), 'var(--r-pill)')
  assert.equal(wrap.get('corner-shape'), 'round')
  assert.equal(wrap.get('left'), '0')
  assert.equal(wrap.get('right'), '0')
  assert.equal(wrap.get('margin-inline'), 'auto')
  assert.equal(wrap.get('bottom'), '12px')
  assert.equal(wrap.get('width'), 'min(264px, calc(100% - 16px))')
  assert.equal(wrap.get('align-items'), 'center')
  assert.equal(wrap.get('padding'), '0 14px')
  assert.ok(![...wrap.values()].some(v => v.includes('translateX')), 'centering must not ride a translate offset')
})

test('text, placeholder and claim seat share the 22px centered line box', () => {
  const ta = declarations('.wrap textarea')
  const lineHeight = ta.get('line-height')
  assert.equal(lineHeight, '16px')
  assert.equal(ta.get('padding'), '3px 0')
  assert.equal(ta.get('min-height'), '22px')
  assert.equal(Number.parseFloat(lineHeight ?? '0') + 3 * 2, 22)
  assert.equal(ta.get('max-height'), 'calc(16px * 5 + 6px)')
  assert.equal(value('.claim', 'line-height'), lineHeight)
  assert.equal(value('.claim', 'font-size'), ta.get('font-size'))
})

test('stop button centers its icon and the pulse bars stay round', () => {
  const stop = declarations('.stop')
  assert.equal(stop.get('display'), 'inline-flex')
  assert.equal(stop.get('align-items'), 'center')
  assert.equal(stop.get('justify-content'), 'center')
  assert.equal(stop.get('line-height'), '1')
  assert.equal(value('.pulse i', 'corner-shape'), 'round')
  assert.equal(value('.pulse i', 'border-radius'), '1px')
})

test('multiline growth keeps the r-md radius swap', () => {
  assert.equal(value(".wrap[data-multiline='true']", 'border-radius'), 'var(--r-md)')
})
