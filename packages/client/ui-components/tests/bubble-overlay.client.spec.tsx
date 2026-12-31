// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

vi.mock('animejs', () => ({
  animate: (_el: unknown, opts: { onComplete?: () => void }) => {
    // Complete the exit immediately so the drop path runs under test.
    opts.onComplete?.()
    return { pause: () => {} }
  },
}))

const { BubbleOverlay } = await import('@lucky/ui-components/bubble-overlay.js')

class TestBroadcastChannel {
  static instances: TestBroadcastChannel[] = []
  readonly listeners = new Set<(event: MessageEvent) => void>()
  readonly sent: unknown[] = []
  closed = false
  constructor(readonly name: string) { TestBroadcastChannel.instances.push(this) }
  addEventListener(_type: string, listener: EventListener): void {
    this.listeners.add(listener as (event: MessageEvent) => void)
  }
  removeEventListener(_type: string, listener: EventListener): void {
    this.listeners.delete(listener as (event: MessageEvent) => void)
  }
  postMessage(data: unknown): void { this.sent.push(data) }
  close(): void { this.closed = true }
  emit(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data } as MessageEvent)
  }
}

let channel: TestBroadcastChannel

beforeEach(() => {
  TestBroadcastChannel.instances = []
  vi.stubGlobal('BroadcastChannel', TestBroadcastChannel)
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('BubbleOverlay lifecycle', () => {
  it('greets, renders pushed bubbles, retires only the ids it was told to retire and drops them', () => {
    const { container } = render(<BubbleOverlay />)
    channel = TestBroadcastChannel.instances[0]!
    expect(channel.name).toBe('lucky:bubbles')
    expect(channel.sent).toContainEqual({ type: 'hello' })

    act(() => {
      channel.emit({ type: 'messages', bubbles: [{ id: 'a', text: 'first' }] })
    })
    expect(container.textContent).toContain('first')
    // A targeted retire starts only that bubble's countdown even while a newer
    // bubble is pushed behind it.
    act(() => { channel.emit({ type: 'retire', ids: ['a'] }) })
    act(() => {
      channel.emit({ type: 'messages', bubbles: [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }] })
    })
    act(() => { vi.advanceTimersByTime(3000) })
    expect(container.textContent).not.toContain('first')
    expect(container.textContent).toContain('second')
    cleanup()
  })

  it('ai-end retires every rendered bubble and lets the stack empty', () => {
    const { container } = render(<BubbleOverlay />)
    channel = TestBroadcastChannel.instances[0]!
    act(() => {
      channel.emit({ type: 'messages', bubbles: [{ id: 'a', text: 'reply' }] })
    })
    expect(container.textContent).toContain('reply')
    act(() => {
      channel.emit({ type: 'ai-end' })
    })
    expect(container.textContent).toContain('reply')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(container.textContent).not.toContain('reply')
  })
})
