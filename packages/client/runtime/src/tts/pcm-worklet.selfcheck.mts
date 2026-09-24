// Self-check for the PCM playback ring: the drop-oldest bound, the credit flow
// control and the drained handshake. Run from apps/server:  pnpm selfcheck
//
// The module under test is an AudioWorkletProcessor, whose scope globals
// (sampleRate, registerProcessor) don't exist in node. They are stubbed before
// the import and the processor is then driven one quantum at a time — no audio
// thread, no AudioContext.
//
// The package's tsconfig is the browser plane (`types: []`), so node's own
// types are pulled in here explicitly — the runner is node, not the browser.
/// <reference types="node" />
import { test } from 'node:test'
import assert from 'node:assert/strict'

type Message = { type: string; free?: number }
interface Port {
  onmessage: ((e: { data: Message }) => void) | null
  postMessage(m: Message): void
}
interface Processor {
  port: Port
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

const scope = globalThis as unknown as Record<string, unknown>
// Every instance built by the module records the messages it posts.
const posted: Message[][] = []
scope.AudioWorkletProcessor = class {
  readonly port: Port
  constructor() {
    const log: Message[] = []
    posted.push(log)
    this.port = {
      onmessage: null,
      postMessage: (m: Message): void => {
        log.push(m)
      },
    }
  }
}
let Ctor: (new () => Processor) | undefined
scope.registerProcessor = (_name: string, ctor: unknown): void => {
  Ctor = ctor as new () => Processor
}
scope.sampleRate = 8

await import('./pcm-worklet.js')

/** One processor on a fresh port. The ring is 30 s of a tiny rate, so the cap
 *  is 240 frames and its boundaries are cheap to drive. */
function ring(rate = 8): {
  p: Processor
  out: Message[]
  write: (samples: number[]) => void
  send: (m: Message) => void
  run: (frames: number) => number[]
} {
  scope.sampleRate = rate
  assert.ok(Ctor, 'the worklet registered a processor')
  const p = new Ctor()
  const out = posted.at(-1)
  assert.ok(out, 'the processor posted through its port')
  const send = (m: Message): void => {
    p.port.onmessage?.({ data: m })
  }
  return {
    p,
    out,
    send,
    write: (samples) => {
      send({ type: 'chunk', samples: Float32Array.from(samples) })
    },
    run: (frames) => {
      const quantum = [new Float32Array(frames)]
      p.process([], [quantum])
      return Array.from(quantum[0])
    },
  }
}

void test('a starved ring plays silence and asks for data once', () => {
  const r = ring()
  assert.deepEqual(r.run(4), [0, 0, 0, 0])
  assert.deepEqual(r.out, [{ type: 'credit', free: 240 }])
})

void test('what was written plays back in order, across quanta', () => {
  const r = ring()
  r.write([1, 2, 3, 4, 5, 6])
  assert.deepEqual(r.run(4), [1, 2, 3, 4])
  assert.deepEqual(r.run(4), [5, 6, 0, 0])
})

/** `n` copies of `v` — the ring's fixtures are long, so they are built here. */
function repeat(n: number, v: number): number[] {
  return new Array<number>(n).fill(v)
}

void test('overflow keeps the newest frames and warns once', () => {
  const r = ring()
  r.write(repeat(240, 1))
  r.write(repeat(10, 2))
  // The ring holds 230 ones then the 10 twos: the oldest ten were the ones dropped.
  assert.deepEqual(r.run(240), [...repeat(230, 1), ...repeat(10, 2)])
  assert.equal(r.out.filter(m => m.type === 'overflow').length, 1)
  // A chunk larger than the whole ring keeps its tail; still one warning.
  r.write(repeat(300, 3))
  assert.deepEqual(r.run(240), repeat(240, 3))
  assert.equal(r.out.filter(m => m.type === 'overflow').length, 1)
})

void test('end plays the rest out, then reports drained once', () => {
  const r = ring()
  r.write([1, 2, 3, 4, 5, 6])
  r.send({ type: 'end' })
  assert.deepEqual(r.run(4), [1, 2, 3, 4])
  assert.equal(r.out.filter(m => m.type === 'drained').length, 0)
  assert.deepEqual(r.run(4), [5, 6, 0, 0])
  r.run(4)
  assert.equal(r.out.filter(m => m.type === 'drained').length, 1)
})

void test('a stop clears the ring and unblocks a drained wait', () => {
  const r = ring()
  r.write([1, 2, 3, 4])
  r.send({ type: 'stop' })
  assert.equal(r.out.filter(m => m.type === 'drained').length, 1)
  assert.deepEqual(r.run(4), [0, 0, 0, 0])
})

void test('a credit is re-armed once the ring drains past the high-water mark', () => {
  const r = ring()
  r.run(1) // arms and spends the first credit
  r.write(repeat(240, 1)) // free 0 — below the low-water mark
  r.run(240) // drains it all — back above the high-water mark
  assert.deepEqual(r.out, [
    { type: 'credit', free: 240 },
    { type: 'credit', free: 240 },
  ])
})

void test('a parked reader is woken at the high-water mark, not later', () => {
  const r = ring() // cap 240, high-water mark 48 frames
  r.run(1)
  r.write(repeat(240, 1))
  r.run(40) // free 40 — still under the mark
  assert.equal(r.out.filter(m => m.type === 'credit').length, 1)
  r.run(8) // free 48 — the credit lands
  assert.deepEqual(r.out.filter(m => m.type === 'credit').length, 2)
})
