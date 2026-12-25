// The admission lock: refuse-new + drain-admitted is the whole contract the
// desktop update handoff relies on. Driven directly — no server involved.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { isAdmissionLocked, lockAdmission, unlockAdmission, withSlot } from '@lucky/api-server/concurrency.js'

void test('the lock refuses new work and resolves only after admitted work drains', async () => {
  let release: () => void = () => {}
  const held = withSlot(() => new Promise<void>((resolve) => { release = resolve }))
  let drained = false
  const locking = lockAdmission().then(() => { drained = true })

  assert.equal(isAdmissionLocked(), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(drained, false, 'the lock resolves before the admitted work let go')
  await assert.rejects(withSlot(async () => {}), /server busy/)

  release()
  await held
  await locking
  assert.equal(drained, true)

  unlockAdmission()
  assert.equal(isAdmissionLocked(), false)
  await withSlot(async () => {})
})
