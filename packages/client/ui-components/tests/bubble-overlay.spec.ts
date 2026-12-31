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

  it('marks evicted ids dead even on an unchanged visible stack', () => {
    // maxVisible is 3: b,c,d fill the window; a is older than the window.
    let state = emptyState()
    state = overlayReducer(state, { type: 'set-messages', next: [msg('b', '2'), msg('c', '3'), msg('d', '4')] })
    const pushes = state.pushes
    const next = overlayReducer(state, { type: 'set-messages', next: [msg('a', '1'), msg('b', '2'), msg('c', '3'), msg('d', '4')] })
    expect(next.bubbles.map(b => b.id)).toEqual(['b', 'c', 'd'])
    expect(next.pushes).toBe(pushes)
    expect(next.dead.has('a')).toBe(true)
    // Repeating the same payload is now a true no-op.
    expect(overlayReducer(next, { type: 'set-messages', next: [msg('a', '1'), msg('b', '2'), msg('c', '3'), msg('d', '4')] })).toBe(next)
    // A later shrink can never revive the capped-away bubble.
    const shrunk = overlayReducer(next, { type: 'set-messages', next: [msg('a', '1'), msg('d', '4')] })
    expect(shrunk.bubbles.map(b => b.id)).toEqual(['d'])
  })

  it('keeps the newest window and drops retired bubbles for good', () => {
    let state = emptyState()
    state = overlayReducer(state, { type: 'set-messages', next: [msg('a', '1'), msg('b', '2'), msg('c', '3'), msg('d', '4')] })
    expect(state.bubbles.map(b => b.id)).toEqual(['b', 'c', 'd'])
    expect(state.dead.has('a')).toBe(true)
    state = overlayReducer(state, { type: 'mark-retiring', ids: ['d'] })
    state = overlayReducer(state, { type: 'retire', id: 'd' })
    expect(state.fading.has('d')).toBe(true)
    state = overlayReducer(state, { type: 'drop', id: 'd' })
    expect(state.bubbles.map(b => b.id)).toEqual(['b', 'c'])
    expect(state.fading.has('d')).toBe(false)
    expect(state.dead.has('d')).toBe(true)
    // A payload re-carrying the dropped id does not resurrect it.
    const replay = overlayReducer(state, { type: 'set-messages', next: [msg('b', '2'), msg('c', '3'), msg('d', '4')] })
    expect(replay.bubbles.map(b => b.id)).toEqual(['b', 'c'])
  })

  it('mark-retiring ignores ids that are already exiting or unrendered', () => {
    let state = emptyState()
    state = overlayReducer(state, { type: 'set-messages', next: [msg('a', 'hi')] })
    state = overlayReducer(state, { type: 'mark-retiring', ids: ['a'] })
    state = overlayReducer(state, { type: 'retire', id: 'a' })
    expect(state.fading.has('a')).toBe(true)
    expect(state.retiring.has('a')).toBe(false)
    // Re-marking a fading bubble must not start a second countdown.
    expect(overlayReducer(state, { type: 'mark-retiring', ids: ['a'] })).toBe(state)
    expect(overlayReducer(state, { type: 'mark-retiring', ids: ['ghost'] })).toBe(state)
    expect(overlayReducer(state, { type: 'retire', id: 'ghost' })).toBe(state)
  })
})
