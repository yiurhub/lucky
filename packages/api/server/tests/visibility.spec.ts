// The console's list rule: which turn-less sessions are rows and which are
// strays from dsh's own window.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { isVisibleSession } from '@lucky/api-server/rpc/visibility.js'

const row = (id: string, blank: boolean, active = false) => ({ id, blank, active })

void test('a session with a turn is always a row', () => {
  assert.equal(isVisibleSession(row('used', false), {}), true)
})

void test('a freshly created session is a row while it is not the seat', () => {
  // The console creates without switching (its own rule), so the binding is
  // what keeps the new row listed.
  assert.equal(isVisibleSession(row('mine', true), { mine: 'lucky' }), true)
})

void test('the seat is a row before its first turn', () => {
  assert.equal(isVisibleSession(row('seat', true, true), {}), true)
})

void test('a blank session dsh opened and left behind is not', () => {
  assert.equal(isVisibleSession(row('session-4cd78b5f', true), { mine: 'lucky' }), false)
  assert.equal(isVisibleSession(row('session-4cd78b5f', true), {}), false)
})
