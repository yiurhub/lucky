// Self-check for the model-selection fold. Run from apps/server:
//   pnpm selfcheck
//
// selection.ts mirrors dsh's `model-selection-projection`, so the cases below
// are dsh's own rules: a pick outranks the last used route until a matching
// request consumes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { foldSelection, nextSelection } = await import('./session-selection.js')

function header(provider: string, model: string, reasoningEffort?: string): { type: string; data: unknown } {
  return {
    type: 'request/header',
    data: { header: { config: { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } } },
  }
}

function pick(provider: string, model: string, reasoningEffort?: string): { type: string; data: unknown } {
  return { type: 'model/selection', data: { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } }
}

void test('an empty log selects nothing', () => {
  assert.equal(nextSelection(foldSelection([])), undefined)
})

void test('a request/header alone is what the next request uses', () => {
  assert.deepEqual(nextSelection(foldSelection([header('a', 'm1')])), { provider: 'a', model: 'm1' })
})

void test('a later pick outranks the last used route', () => {
  assert.deepEqual(nextSelection(foldSelection([header('a', 'm1'), pick('a', 'm2')])), { provider: 'a', model: 'm2' })
})

void test('a matching request consumes the pick', () => {
  const state = foldSelection([pick('a', 'm2'), header('a', 'm2')])
  assert.equal(state.pending, undefined)
  assert.deepEqual(nextSelection(state), { provider: 'a', model: 'm2' })
})

void test('a non-matching request leaves the pick standing', () => {
  assert.deepEqual(nextSelection(foldSelection([pick('a', 'm2'), header('a', 'm1')])), { provider: 'a', model: 'm2' })
})

void test('effort rides the route; an absent or empty one is unset, not a value', () => {
  assert.deepEqual(nextSelection(foldSelection([pick('a', 'm1', 'high')])), {
    provider: 'a',
    model: 'm1',
    reasoningEffort: 'high',
  })
  assert.deepEqual(nextSelection(foldSelection([header('a', 'm1', '')])), { provider: 'a', model: 'm1' })
})

void test('malformed records fold to nothing', () => {
  const state = foldSelection([
    { type: 'request/header', data: {} },
    { type: 'model/selection', data: { provider: 'a' } },
  ])
  assert.equal(nextSelection(state), undefined)
})

void test('unrelated events are no-ops', () => {
  assert.deepEqual(nextSelection(foldSelection([header('a', 'm1'), { type: 'turn/start' }])), {
    provider: 'a',
    model: 'm1',
  })
})
