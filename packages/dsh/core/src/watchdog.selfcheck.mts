// Self-check for the dsh host watchdog's give-up rule. Run from apps/server:
//   pnpm selfcheck
//
// watchdog.ts is dependency-free on purpose: importing host.js drags the
// process logger, whose pino exit hook fails the test runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { probeStep } = await import('./watchdog.js')

void test('a single missed probe does not restart anything', () => {
  assert.deepEqual(probeStep(false, 0, 0), { fails: 1, action: 'wait' })
  assert.deepEqual(probeStep(false, 1, 0), { fails: 2, action: 'wait' })
})

void test('an answering host clears the miss counter', () => {
  assert.deepEqual(probeStep(true, 2, 1), { fails: 0, action: 'wait' })
})

void test('three consecutive misses ask for a restart', () => {
  assert.deepEqual(probeStep(false, 2, 0), { fails: 0, action: 'restart' })
})

void test('the restart budget is spent after three reboots, and stands down', () => {
  assert.deepEqual(probeStep(false, 2, 2), { fails: 0, action: 'restart' })
  assert.deepEqual(probeStep(false, 2, 3), { fails: 0, action: 'giveup' })
})
