// Self-check for awaitAllPhases: resolves from state notifications when every
// phase settles, with the timeout as the only deadline.
import assert from 'node:assert/strict'
import { test } from 'vitest'

const { awaitAllPhases, markPhaseReady, registerPhase } = await import('@lucky/bootstrap/state.js')

void test('resolves once every registered phase settles, without polling', async () => {
  await awaitAllPhases(100)
  registerPhase('a')
  registerPhase('b')
  let done = false
  const pending = awaitAllPhases(5_000).then(() => { done = true })
  markPhaseReady('a')
  await Promise.resolve()
  assert.equal(done, false)
  markPhaseReady('b')
  await pending
  assert.equal(done, true)
})

void test('resolves on the timeout when a phase never settles', async () => {
  registerPhase('never')
  const start = Date.now()
  await awaitAllPhases(25)
  assert.ok(Date.now() - start >= 15)
  markPhaseReady('never')
})
