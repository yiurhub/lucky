// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { BubbleMessage } from '@lucky/chat/bubble.js'
import { overlayReducer, type OverlayState } from '@lucky/ui-components/bubble-overlay.js'

function emptyState(): OverlayState {
  return {
    bubbles: [],
    pushes: 0,
    retiring: new Set<string>(),
    fading: new Set<string>(),
    dead: new Set<string>(),
    anchor: null,
  }
}

function msg(id: string, text: string): BubbleMessage {
  return { id, text }
}

describe('bubble overlay reducer', () => {
  it('keeps the same state when a pushed stack is unchanged', () => {
    let state = emptyState()
    state = overlayReducer(state, { type: 'set-messages', next: [msg('a', 'hi')] })
    const pushes = state.pushes
    const unchanged = overlayReducer(state, { type: 'set-messages', next: [msg('a', 'hi')] })
    expect(unchanged).toBe(state)
    expect(unchanged.pushes).toBe(pushes)
  })

  it('reuses unchanged bubble objects while updating the streaming one', () => {
    let state = emptyState()
    state = overlayReducer(state, { type: 'set-messages', next: [msg('a', 'old'), msg('b', 'stream')] })
    const settled = state.bubbles[0]
    state = overlayReducer(state, { type: 'set-messages', next: [msg('a', 'old'), msg('b', 'stream more')] })
    expect(state.bubbles[0]).toBe(settled)
    expect(state.bubbles[1]?.text).toBe('stream more')
    expect(state.pushes).toBe(2)
  })

  it('ignores identical anchors and repeat retire marks', () => {
    let state = emptyState()
    const anchored = overlayReducer(state, { type: 'set-anchor', anchor: { x: 10, y: 20 } })
    expect(overlayReducer(anchored, { type: 'set-anchor', anchor: { x: 10, y: 20 } })).toBe(anchored)
    expect(overlayReducer(anchored, { type: 'set-anchor', anchor: { x: 11, y: 20 } })).not.toBe(anchored)

    state = overlayReducer(emptyState(), { type: 'set-messages', next: [msg('a', 'hi')] })
    const marked = overlayReducer(state, { type: 'mark-retiring', ids: ['a'] })
    expect(marked.retiring.has('a')).toBe(true)
    expect(overlayReducer(marked, { type: 'mark-retiring', ids: ['a'] })).toBe(marked)
  })

  it('bumps pushes for an empty push so the hide effect runs', () => {
    const state = emptyState()
    const next = overlayReducer(state, { type: 'set-messages', next: [] })
    expect(next).not.toBe(state)
    expect(next.pushes).toBe(1)
    expect(next.bubbles).toEqual([])
  })
})

describe('bubble absence is not destruction', () => {
  it('keeps a prose placeholder that a Think row temporarily supersedes and revives it with text', () => {
    const placeholder: BubbleMessage = { id: 'a', text: '', speech: { revealTo: 0, current: null } }
    const think: BubbleMessage = { id: 't', text: 'Thinking', kind: 'thinking', think: 'hmm', running: true }
    let state = overlayReducer(emptyState(), { type: 'set-messages', next: [placeholder] })
    expect(state.bubbles.map(b => b.id)).toEqual(['a'])
    // The live Think row supersedes the empty placeholder: absent, not dead.
    state = overlayReducer(state, { type: 'set-messages', next: [think] })
    expect(state.bubbles.map(b => b.id)).toEqual(['t'])
    expect(state.dead.has('a')).toBe(false)
    // The prose row returns with the same id once text arrives.
    const prose: BubbleMessage = { id: 'a', text: 'Hello world.', speech: { revealTo: 6, current: 'Hello' } }
    state = overlayReducer(state, { type: 'set-messages', next: [think, prose] })
    expect(state.bubbles.map(b => b.id)).toEqual(['t', 'a'])
    expect(state.bubbles[1]?.text).toBe('Hello world.')
  })

  it('shows a queued prose bubble after the speaking bubble releases it (absent then back)', () => {
    const speaking: BubbleMessage = { id: 'a', text: 'First.', speech: { revealTo: 3, current: 'First.' } }
    const second: BubbleMessage = { id: 'b', text: 'Second.', speech: { revealTo: 0, current: null } }
    let state = overlayReducer(emptyState(), { type: 'set-messages', next: [speaking, second] })
    // The projection queues B behind the speaking A: B left the payload.
    state = overlayReducer(state, { type: 'set-messages', next: [speaking] })
    expect(state.dead.has('b')).toBe(false)
    const released: BubbleMessage = { id: 'a', text: 'First.', speech: { revealTo: 6, current: null } }
    state = overlayReducer(state, { type: 'set-messages', next: [released, second] })
    expect(state.bubbles.map(b => b.id)).toEqual(['a', 'b'])
  })

  it('does not revive a bubble that finished its exit and was dropped', () => {
    const msg: BubbleMessage = { id: 'a', text: 'Hi' }
    let state = overlayReducer(emptyState(), { type: 'set-messages', next: [msg] })
    state = overlayReducer(state, { type: 'mark-retiring', ids: ['a'] })
    state = overlayReducer(state, { type: 'retire', id: 'a' })
    state = overlayReducer(state, { type: 'drop', id: 'a' })
    expect(state.dead.has('a')).toBe(true)
    state = overlayReducer(state, { type: 'set-messages', next: [msg] })
    expect(state.bubbles).toEqual([])
  })
})

describe('speaking bubble hold', () => {
  it('keeps a still-sounding prose bubble out of retiring until its TTS finishes', () => {
    const speaking: BubbleMessage = { id: 'a', text: 'hello world', speech: { revealTo: 5, current: 'hello' } }
    const next: BubbleMessage = { id: 'b', text: 'next' }
    let state = overlayReducer(emptyState(), { type: 'set-messages', next: [speaking, next] })
    expect(state.bubbles.map(b => b.id)).toEqual(['a', 'b'])
    expect(state.retiring.has('a')).toBe(false)

    // Final segment still sounding after the text is fully revealed.
    const soundingLast: BubbleMessage = { ...speaking, speech: { revealTo: 11, current: 'world' } }
    state = overlayReducer(state, { type: 'set-messages', next: [soundingLast, next] })
    expect(state.retiring.has('a')).toBe(false)

    // Audio ended: the normal countdown begins.
    const done: BubbleMessage = { ...speaking, speech: { revealTo: 11, current: null } }
    state = overlayReducer(state, { type: 'set-messages', next: [done, next] })
    expect(state.retiring.has('a')).toBe(true)
  })

  it('mark-retiring retires even a still-sounding bubble (ai-end is authoritative)', () => {
    // The pet emits ai-end only after the turn's voice has drained; the last
    // pushed speech field can still name the final segment, so the marking
    // must not let that stale field keep the newest bubble on screen forever.
    const speaking: BubbleMessage = { id: 'a', text: 'hello world', speech: { revealTo: 5, current: 'hello' } }
    let state = overlayReducer(emptyState(), { type: 'set-messages', next: [speaking] })
    state = overlayReducer(state, { type: 'mark-retiring', ids: ['a'] })
    expect(state.retiring.has('a')).toBe(true)
    // A plain bubble retires on the same marking.
    const plain: BubbleMessage = { id: 'b', text: 'hello world' }
    state = overlayReducer(emptyState(), { type: 'set-messages', next: [plain] })
    state = overlayReducer(state, { type: 'mark-retiring', ids: ['b'] })
    expect(state.retiring.has('b')).toBe(true)
  })
})
