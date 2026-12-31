/// <reference types="node" />
import { afterEach, beforeEach, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import {
  bubble,
  createStreamCoalescer,
  STREAM_FLUSH_INTERVAL_MS,
} from '@lucky/client-runtime/events/bubble-api.js'

interface FrameHarness {
  clock: number
  step(advanceMs?: number): void
  pending(): number
  requestFrame: (cb: (time: number) => void) => number
  cancelFrame: (handle: number) => void
}

function makeFrames(): FrameHarness {
  const frames = new Map<number, (time: number) => void>()
  let nextId = 1
  const harness: FrameHarness = {
    clock: 0,
    step(advanceMs = 0) {
      harness.clock += advanceMs
      const batch = [...frames.values()]
      frames.clear()
      for (const run of batch) run(harness.clock)
    },
    pending: () => frames.size,
    requestFrame(cb) {
      const id = nextId++
      frames.set(id, cb)
      return id
    },
    cancelFrame(handle) {
      frames.delete(handle)
    },
  }
  return harness
}

let frames: FrameHarness
beforeEach(() => {
  frames = makeFrames()
  vi.stubGlobal('requestAnimationFrame', frames.requestFrame)
  vi.stubGlobal('cancelAnimationFrame', frames.cancelFrame)
})

afterEach(() => {
  vi.unstubAllGlobals()
  bus.clear()
})

function collector() {
  const events: Array<{ event: string; payload: unknown }> = []
  const offs = [
    'chat:ai-start',
    'chat:ai-token',
    'chat:ai-bubble-end',
    'chat:ai-notice',
    'chat:delegate-start',
    'chat:delegate-token',
    'chat:delegate-bubble-end',
  ].map(event => bus.on(event, (payload) => { events.push({ event, payload }) }))
  return {
    events,
    dispose: () => { for (const off of offs) off() },
  }
}

void test('stream coalescer emits the first delta on the next frame and paces bursts', () => {
  const emitted: string[] = []
  const c = createStreamCoalescer(t => emitted.push(t), {
    intervalMs: STREAM_FLUSH_INTERVAL_MS,
    now: () => frames.clock,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  })
  c.push('a')
  frames.step(0)
  assert.deepEqual(emitted, ['a'])

  c.push('b')
  c.push('c')
  frames.step(16)
  assert.deepEqual(emitted, ['a'], 'deltas inside the interval stay buffered')
  assert.equal(frames.pending(), 1)
  frames.step(16)
  assert.deepEqual(emitted, ['a', 'bc'])
})

void test('flush emits the buffered tail synchronously once and cancels the frame', () => {
  const emitted: string[] = []
  const c = createStreamCoalescer(t => emitted.push(t), {
    intervalMs: STREAM_FLUSH_INTERVAL_MS,
    now: () => frames.clock,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  })
  c.push('a')
  frames.step(0)
  c.push('tail')
  frames.step(16)
  c.flush()
  assert.deepEqual(emitted, ['a', 'tail'])
  assert.equal(frames.pending(), 0)
  c.flush()
  assert.deepEqual(emitted, ['a', 'tail'], 'flush is idempotent')
})

void test('cancel drops buffered text without emitting', () => {
  const emitted: string[] = []
  const c = createStreamCoalescer(t => emitted.push(t), {
    intervalMs: STREAM_FLUSH_INTERVAL_MS,
    now: () => frames.clock,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  })
  c.push('dropped')
  c.cancel()
  frames.step(16)
  c.flush()
  assert.deepEqual(emitted, [])
  assert.equal(frames.pending(), 0)
})

void test('paced token bursts reassemble the exact stream', () => {
  const emitted: string[] = []
  const c = createStreamCoalescer(t => emitted.push(t), {
    intervalMs: STREAM_FLUSH_INTERVAL_MS,
    now: () => frames.clock,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  })
  const tokens = Array.from({ length: 40 }, (_, i) => `t${i} `)
  for (let i = 0; i < tokens.length; i++) {
    c.push(tokens[i]!)
    if (i % 4 === 3) frames.step(16)
  }
  c.flush()
  assert.equal(emitted.join(''), tokens.join(''))
  assert.ok(emitted.length < tokens.length, 'bursts collapse into fewer emits')
})

void test('bubble text writer coalesces tokens and flushes the tail at close', () => {
  const c = collector()
  const w = bubble.open('text')
  w.push('he')
  w.push('llo')
  frames.step(0)
  w.push(' wo')
  frames.step(16)
  w.push('rld')
  frames.step(16)
  w.push('!')
  w.close()
  c.dispose()
  assert.deepEqual(
    c.events.map(e => e.event),
    ['chat:ai-start', 'chat:ai-token', 'chat:ai-token', 'chat:ai-token', 'chat:ai-bubble-end'],
  )
  assert.deepEqual(
    c.events.filter(e => e.event === 'chat:ai-token').map(e => e.payload),
    ['hello', ' world', '!'],
  )
})

void test('bubble show emits a single notice event that cannot disturb a live stream', () => {
  const c = collector()
  bubble.show('one-shot')
  c.dispose()
  assert.deepEqual(c.events, [
    { event: 'chat:ai-notice', payload: { text: 'one-shot' } },
  ])
})

void test('bubble show ignores empty or whitespace-only text', () => {
  const c = collector()
  bubble.show('')
  bubble.show('   \n')
  c.dispose()
  assert.deepEqual(c.events, [])
})

void test('coalescer can be reused after cancel and closing an empty writer emits no token', () => {
  const emitted: string[] = []
  const c = createStreamCoalescer(t => emitted.push(t), {
    intervalMs: STREAM_FLUSH_INTERVAL_MS,
    now: () => frames.clock,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  })
  c.push('dropped')
  c.cancel()
  c.push('kept')
  frames.step(0)
  assert.deepEqual(emitted, ['kept'])

  const events = collector()
  const w = bubble.open('text')
  w.close()
  events.dispose()
  assert.deepEqual(events.events.map(e => e.event), ['chat:ai-start', 'chat:ai-bubble-end'])
  assert.equal(frames.pending(), 0)
})

void test('cancelling a superseded writer drops its tail without emitting a boundary', () => {
  const c = collector()
  const w = bubble.open('text')
  w.push('old ')
  w.cancel()
  frames.step(0)
  c.dispose()
  assert.deepEqual(c.events.map(e => e.event), ['chat:ai-start'])

  const c2 = collector()
  const peer = bubble.openAgent('peer')
  peer.push('stale')
  peer.cancel()
  frames.step(0)
  c2.dispose()
  assert.deepEqual(c2.events.map(e => e.event), ['chat:delegate-start', 'chat:delegate-bubble-end'])
})

void test('delegate writer coalesces per-peer tokens', () => {
  const c = collector()
  const w = bubble.openAgent('peer')
  w.push('a')
  w.push('b')
  frames.step(0)
  w.push('c')
  w.close()
  c.dispose()
  assert.deepEqual(c.events, [
    { event: 'chat:delegate-start', payload: { agent: 'peer' } },
    { event: 'chat:delegate-token', payload: { agent: 'peer', text: 'ab' } },
    { event: 'chat:delegate-token', payload: { agent: 'peer', text: 'c' } },
    { event: 'chat:delegate-bubble-end', payload: { agent: 'peer' } },
  ])
})
