// @vitest-environment jsdom
/// <reference types="node" />
import { afterEach, beforeEach, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { bus } from '@lucky/client-runtime/events/event-bus.js'

interface MockCall {
  req: { signal?: AbortSignal }
  onToken: (t: string) => void
  onControl: (chunk: unknown) => void
  resolve: () => void
  settled: boolean
}

const harness = vi.hoisted(() => ({
  calls: [] as MockCall[],
}))

vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  streamChat: (
    req: { signal?: AbortSignal },
    onToken: (t: string) => void,
    _onError: (e: Error) => void,
    onControl: (chunk: unknown) => void,
  ) => new Promise<void>((resolve) => {
    const call: MockCall = { req, onToken, onControl, resolve: () => resolve(), settled: false }
    harness.calls.push(call)
    req.signal?.addEventListener('abort', () => {
      if (!call.settled) { call.settled = true; resolve() }
    }, { once: true })
  }),
  tts: vi.fn(),
  readTTSStream: vi.fn(),
}))

const { sendMessage, cancelActive, discardActive } = await import('@lucky/chat/sse-client.js')

function makeFrames(): { step(): void } {
  const pending = new Map<number, () => void>()
  let next = 1
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    const id = next++
    pending.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { pending.delete(id) })
  return {
    step(): void {
      const batch = [...pending.values()]
      pending.clear()
      for (const cb of batch) cb()
    },
  }
}

let frames: { step(): void }
let events: Array<{ event: string; payload: unknown }>
let offs: Array<() => void>

beforeEach(() => {
  harness.calls.length = 0
  frames = makeFrames()
  events = []
  offs = [
    'chat:ai-start',
    'chat:ai-token',
    'chat:ai-bubble-end',
    'chat:ai-end',
  ].map(event => bus.on(event, (payload) => { events.push({ event, payload }) }))
})

afterEach(() => {
  for (const off of offs) off()
  cancelActive()
  vi.unstubAllGlobals()
})

void test('a superseded stream never flushes its tail or ends the new turn', async () => {
  const first = sendMessage({ message: 'one' })
  const call1 = harness.calls[0]!
  call1.onToken('old ')
  // Second send aborts the first before its coalescer flushed.
  const second = sendMessage({ message: 'two' })
  const call2 = harness.calls[1]!
  assert.equal(call1.req.signal?.aborted, true)
  await first
  // Late frames/cleanup from the superseded stream are dropped.
  call1.onToken('stale')
  call1.onControl({ type: 'content', data: 'stale' })
  frames.step()
  assert.deepEqual(events.map(e => e.event), ['chat:ai-start', 'chat:ai-start'])
  assert.equal(events.filter(e => e.event === 'chat:ai-end').length, 0)

  // The new turn still streams, commits and ends normally.
  call2.onToken('new ')
  frames.step()
  call2.onToken('reply')
  call2.settled = true
  call2.resolve()
  await second
  assert.deepEqual(events.map(e => e.event), [
    'chat:ai-start',
    'chat:ai-start',
    'chat:ai-token',
    'chat:ai-token',
    'chat:ai-bubble-end',
    'chat:ai-end',
  ])
  assert.deepEqual(events.filter(e => e.event === 'chat:ai-token').map(e => e.payload), ['new ', 'reply'])
})

void test('user cancel keeps the normal end path so the partial bubble commits', async () => {
  const pending = sendMessage({ message: 'stop me' })
  const call = harness.calls[0]!
  call.onToken('partial')
  frames.step()
  cancelActive()
  await pending
  assert.deepEqual(events.map(e => e.event), [
    'chat:ai-start',
    'chat:ai-token',
    'chat:ai-bubble-end',
    'chat:ai-end',
  ])
  assert.equal(events[1]?.payload, 'partial')
})

void test('discarding the active stream (session switch / clear) emits no boundary or end', async () => {
  const pending = sendMessage({ message: 'old session turn' })
  const call = harness.calls[0]!
  call.onToken('late ')
  discardActive()
  call.onToken('ignored')
  call.onControl({ type: 'content', data: 'ignored' })
  await pending
  frames.step()
  assert.deepEqual(events.map(e => e.event), ['chat:ai-start'])
  assert.equal(events.filter(e => e.event === 'chat:ai-end').length, 0)
})
