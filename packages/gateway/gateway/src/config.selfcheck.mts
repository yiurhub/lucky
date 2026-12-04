// Self-check for the gateway's park-deadline config read. Run from apps/server:
//   pnpm selfcheck
//
// The deadline is the one value that must never resolve to "wait forever": a
// turn whose approval nobody answers strands the model until someone notices.
// So every unusable value — absent, zero, negative, text — has to fall back to
// the transport default rather than reach the relay.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GatewayConfig } from './types.js'
import { DEFAULT_RESET_POLICY } from './types.js'

const { coercePositiveInt, parkTimeoutMs } = await import('./config.js')

const DEFAULT_MS = 10 * 60_000

function configOf(parkTimeoutMinutes?: number): GatewayConfig {
  return {
    platforms: parkTimeoutMinutes === undefined
      ? {}
      : { inst: { platform: 'qqbot', parkTimeoutMinutes } as never },
    sessionReset: { ...DEFAULT_RESET_POLICY },
  }
}

void test('an instance with no deadline keeps the default', () => {
  assert.equal(parkTimeoutMs(configOf(), 'inst', DEFAULT_MS), DEFAULT_MS)
  assert.equal(parkTimeoutMs(configOf(), 'other-instance', DEFAULT_MS), DEFAULT_MS)
})

void test('a configured deadline is minutes', () => {
  assert.equal(parkTimeoutMs(configOf(5), 'inst', DEFAULT_MS), 5 * 60_000)
})

void test('a typed value cannot reach the relay', () => {
  // `parkTimeoutMs` multiplies whatever the config carries, so the parse is the
  // only thing standing between a hand edit and a `NaN`/0/negative deadline —
  // `setTimeout` reads those as 0, i.e. every park is refused instantly.
  for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 'abc', '', '  ', null, {}, [], true]) {
    assert.equal(coercePositiveInt(bad), undefined, `${JSON.stringify(bad)} must be unset`)
    assert.ok(Number.isFinite(coercePositiveInt(bad) ?? 1), 'and never a non-finite ms')
  }
})

void test('a usable value survives the parse, as a whole number', () => {
  assert.equal(coercePositiveInt(5), 5)
  assert.equal(coercePositiveInt('7'), 7)
  assert.equal(coercePositiveInt(' 2.9 '), 2)
})
