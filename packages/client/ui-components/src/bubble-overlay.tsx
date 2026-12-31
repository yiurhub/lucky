import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { Bubble, sameBubbleMessage, type BubbleMessage } from '@lucky/chat/bubble.js'
import { CHAT_LIMITS } from '@lucky/client-runtime/core/config.js'
import overlayCss from './bubble-overlay.module.css'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'

// Mirror of BubbleMessage. Tool calls arrive as their own {id, text}
// bubble (text = tool name, then name + result) and render through the
// same path as prose — no special fields needed here.
type BubbleMsg = BubbleMessage

interface Anchor {
  /** Model head x in the overlay window's client coords. */
  x: number
  /** Model head y in the overlay window's client coords. */
  y: number
}

const BUBBLE_HEAD_GAP_PX = 8
/** How long a bubble survives once it stops being the newest one — or once
 *  its round ends. The countdown then destroys it outright: dropped from
 *  the stack and from state, never parked as a hidden or transparent node. */
const BUBBLE_LIFETIME_MS = 3_000

export interface OverlayState {
  bubbles: BubbleMsg[]
  /** How many pushes have been applied. Lets the "nothing left to paint"
   *  check below re-run after a push that changes nothing — a payload whose
   *  ids are all already destroyed leaves the stack empty, and main re-showed
   *  the window for it. */
  pushes: number
  /** Ids past their newest slot, counting down to teardown. */
  retiring: Set<string>
  /** Ids running the anime.js exit; dropped the moment it completes. */
  fading: Set<string>
  /** Ids already destroyed, newest last. A payload that re-carries one must
   *  not revive it: the pet's bubble window shifts on its own (a thinking
   *  phase opening, the tool-row cap, the store's message cap), and a bubble
   *  the user watched die must not come back on the next reshuffle. Bounded —
   *  beyond DEAD_MAX the oldest ids fall off, which only frees an id no live
   *  bubble can still carry. */
  dead: Set<string>
  anchor: Anchor | null
}

/** How many destroyed ids to remember (a few hundred bytes, one round's worth). */
const DEAD_MAX = 64

/** Record a destruction, evicting the oldest id past the bound. */
function markDead(dead: Set<string>, id: string): void {
  dead.delete(id)
  dead.add(id)
  while (dead.size > DEAD_MAX) {
    const oldest = dead.values().next().value
    if (oldest === undefined) break
    dead.delete(oldest)
  }
}

type OverlayAction =
  | { type: 'set-messages'; next: BubbleMsg[] }
  | { type: 'set-anchor'; anchor: Anchor | null }
  | { type: 'mark-retiring'; ids: string[] }
  | { type: 'retire'; id: string }
  | { type: 'drop'; id: string }

export function overlayReducer(state: OverlayState, action: OverlayAction): OverlayState {
  switch (action.type) {
    case 'set-messages': {
      // Hard display cap: only the newest CHAT_LIMITS.maxVisible entries are
      // ever in the stack. Anything that leaves the window — pushed out by a
      // newer bubble, dropped from the payload, or already destroyed — is
      // destroyed here and stays dead for the rest of the round.
      const windowed = action.next.slice(-CHAT_LIMITS.maxVisible)
      const capped = windowed.filter(m => !state.dead.has(m.id))
      const keep = new Set(capped.map(m => m.id))
      // Record every id leaving the displayed set — including evicted /
      // already-dead payload entries on an otherwise unchanged push, so a
      // later reshuffle can never revive a bubble the overlay capped away.
      let dead: Set<string> | undefined
      for (const b of state.bubbles) {
        if (keep.has(b.id) || (dead?.has(b.id) ?? state.dead.has(b.id))) continue
        dead ??= new Set(state.dead)
        markDead(dead, b.id)
      }
      for (const m of action.next) {
        if (keep.has(m.id) || (dead?.has(m.id) ?? state.dead.has(m.id))) continue
        dead ??= new Set(state.dead)
        markDead(dead, m.id)
      }
      // The pet re-pushes the whole stack on every stream frame; when not a
      // single bubble changed, reuse the previous entries and skip the
      // re-render (the overlay must not churn every frame).
      const unchanged = capped.length === state.bubbles.length
        && capped.every((m, index) => {
          const prior = state.bubbles.at(index)
          return prior !== undefined && prior.id === m.id && sameBubbleMessage(prior, m)
        })
      if (unchanged) {
        if (capped.length === 0) {
          // An empty stack still needs `pushes` to bump so the hide effect
          // runs for a payload main re-showed the window for.
          return { ...state, pushes: state.pushes + 1, ...(dead !== undefined ? { dead } : {}) }
        }
        return dead !== undefined ? { ...state, dead } : state
      }
      const retiring = new Set([...state.retiring].filter(id => keep.has(id)))
      const fading = new Set([...state.fading].filter(id => keep.has(id)))
      // Every survivor that just lost the newest slot starts its countdown.
      // One already counting keeps the remainder of its own window.
      const newest = capped.length === 0 ? null : capped[capped.length - 1].id
      for (const m of capped) {
        if (m.id !== newest && !fading.has(m.id)) retiring.add(m.id)
      }
      const bubbles = capped.map((m, index) => {
        const prior = state.bubbles.at(index)
        return prior !== undefined && prior.id === m.id && sameBubbleMessage(prior, m) ? prior : m
      })
      return { ...state, pushes: state.pushes + 1, bubbles, retiring, fading, dead: dead ?? state.dead }
    }
    case 'set-anchor': {
      const anchor = action.anchor
      const current = state.anchor
      if (anchor === null) return current === null ? state : { ...state, anchor: null }
      if (current !== null && current.x === anchor.x && current.y === anchor.y) return state
      return { ...state, anchor }
    }
    case 'mark-retiring': {
      // Intersect with currently-rendered ids: callers snapshot refs that can
      // be one batch behind a drop, and a countdown without a rendered bubble
      // would linger as a dead entry in state. Already-exiting bubbles keep
      // their exit animation; re-marking them would restart a countdown.
      const rendered = new Set(state.bubbles.map(m => m.id))
      let changed = false
      const retiring = new Set(state.retiring)
      for (const id of action.ids) {
        if (rendered.has(id) && !retiring.has(id) && !state.fading.has(id)) {
          retiring.add(id)
          changed = true
        }
      }
      return changed ? { ...state, retiring } : state
    }
    case 'retire': {
      // Countdown over — hand the bubble to the exit, which unmounts it.
      if (!state.retiring.has(action.id)) return state
      const retiring = new Set(state.retiring)
      retiring.delete(action.id)
      const fading = new Set(state.fading)
      fading.add(action.id)
      return { ...state, retiring, fading }
    }
    case 'drop': {
      const fading = new Set(state.fading)
      fading.delete(action.id)
      const retiring = new Set(state.retiring)
      retiring.delete(action.id)
      const dead = new Set(state.dead)
      markDead(dead, action.id)
      return {
        ...state,
        bubbles: state.bubbles.filter(b => b.id !== action.id),
        fading,
        retiring,
        dead,
      }
    }
    default:
      return state
  }
}

/** Bubble overlay window — click-through, paints the chat bubble stack
 *  above the pet's head. The pet window is the source of truth and
 *  pushes the render-ready bubble list + head anchor (already in the
 *  overlay's own client coords) via IPC. The stack cap is the only state
 *  it owns: at most CHAT_LIMITS.maxVisible bubbles render, and every one
 *  of them — error lines and one-shot bubbles included — is destroyed
 *  BUBBLE_LIFETIME_MS after it stops being the newest one (or after the
 *  round ends), whichever comes first. When the stack empties, main hides
 *  the window: an idle overlay costs the compositor nothing. */
export function BubbleOverlay(): React.JSX.Element {
  const [state, dispatch] = useReducer(overlayReducer, {
    bubbles: [],
    pushes: 0,
    retiring: new Set<string>(),
    fading: new Set<string>(),
    dead: new Set<string>(),
    anchor: null,
  })
  const { bubbles, retiring, fading, anchor, pushes } = state
  // Window size drives the stack geometry; track it so a display/resize keeps
  // the inline left/right/bottom and side choice in sync without a bubble push.
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  useEffect(() => {
    const onResize = (): void => {
      const w = window.innerWidth
      const h = window.innerHeight
      setViewport(prev => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [])

  // Refs so the ai-end callback always reads live state — a closure
  // snapshot would be stale by the time the event fires.
  const bubblesRef = useRef(bubbles)
  bubblesRef.current = bubbles
  // Fullscreen transparent WebGL surface: the legacy WGL ANGLE backend only
  // composites a pure-DOM transparent window when it owns a WebGL surface.
  // Mount it only while bubbles are on screen — an idle overlay must not run
  // a fullscreen WebGL loop.
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const hasBubbles = bubbles.length > 0
  useEffect(() => {
    if (!hasBubbles) return
    const canvas = canvasRef.current
    if (!canvas) return
    const gl =
      (canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true })) ??
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null)
    if (!gl) return
    const fit = (): void => {
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(2, Math.floor(window.innerWidth * dpr))
      canvas.height = Math.max(2, Math.floor(window.innerHeight * dpr))
    }
    fit()
    const clear = (): void => {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    // The surface only has to exist for compositing — a transparent canvas
    // needs one clear per resize, not a fullscreen 60 Hz clear loop.
    let raf = requestAnimationFrame(clear)
    const onResize = (): void => {
      fit()
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(clear)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      cancelAnimationFrame(raf)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [hasBubbles])

  useEffect(() => {
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('lucky:bubbles')
    const onChannel = (event: MessageEvent): void => {
      const data = event.data as { type?: string; bubbles?: BubbleMsg[]; ids?: unknown } | null
      if (data?.type === 'messages' && Array.isArray(data.bubbles)) {
        dispatch({ type: 'set-messages', next: data.bubbles })
      } else if (data?.type === 'retire' && Array.isArray(data.ids)) {
        const ids = data.ids.filter((id): id is string => typeof id === 'string')
        if (ids.length > 0) dispatch({ type: 'mark-retiring', ids })
      } else if (data?.type === 'ai-end') {
        dispatch({ type: 'mark-retiring', ids: bubblesRef.current.map(m => m.id) })
      }
    }
    channel?.addEventListener('message', onChannel)
    channel?.postMessage({ type: 'hello' })
    const offAnchor = onShellEvent('bubble:anchor', (p) => {
      const a = p as Partial<Anchor>
      if (typeof a.x === 'number' && typeof a.y === 'number') {
        dispatch({ type: 'set-anchor', anchor: { x: a.x, y: a.y } })
      }
    })
    return () => {
      channel?.removeEventListener('message', onChannel)
      channel?.close()
      offAnchor()
    }
  }, [])

  // One timer per retiring id, started when it enters the set and never
  // restarted: a bubble's remaining life is whatever its own countdown has
  // left, no matter how often the pet re-pushes the stack mid-window.
  const timersRef = useRef(new Map<string, number>())
  const retiringKey = [...retiring].sort().join('\n')
  useEffect(() => {
    const timers = timersRef.current
    for (const id of retiring) {
      if (timers.has(id)) continue
      timers.set(
        id,
        window.setTimeout(() => {
          timers.delete(id)
          dispatch({ type: 'retire', id })
        }, BUBBLE_LIFETIME_MS),
      )
    }
    for (const [id, t] of timers) {
      if (retiring.has(id)) continue
      window.clearTimeout(t)
      timers.delete(id)
    }
  }, [retiringKey])
  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const t of timers.values()) window.clearTimeout(t)
      timers.clear()
    }
  }, [])

  // Exit removal is per-bubble: each Bubble's anime.js exit calls this on
  // completion, so the element is unmounted precisely when its animation
  // ends (no opacity:0 ghosts, no central fade timer to keep in sync).
  const onFadeDone = useCallback((id: string) => {
    dispatch({ type: 'drop', id })
  }, [])

  // The stack is the whole truth about this window's content, so it also owns
  // the window's visibility: whenever it holds nothing to paint — right after
  // a push, and again once the last bubble's exit animation has dropped it —
  // main is told to take the (transparent, fullscreen, always-on-top) window
  // off the compositor instead of leaving it there with a live WebGL loop.
  useEffect(() => {
    if (bubbles.length > 0) return
    void shell?.bubble.empty()
  }, [pushes, bubbles.length])

  // Newest first so the flex column-reverse lands the newest at the
  // bottom (nearest the head) and older bubbles rise upward. The reducer
  // already holds the stack at the display cap, so this is the whole set.
  const ordered = [...bubbles].reverse()

  // Fallback anchor: the pet hasn't pushed one yet (still loading, no
  // model, or the poll gave up).
  const a = anchor ?? { x: viewport.w / 2, y: viewport.h * 0.4 }

  const bottom = Math.max(BUBBLE_HEAD_GAP_PX, viewport.h - a.y + BUBBLE_HEAD_GAP_PX)

  // Stack sits on the OPPOSITE side of the model so it never covers
  // the character.
  const BUBBLE_MAX_W = 280
  const BUBBLE_TO_MODEL = 30
  const onRightHalf = a.x >= viewport.w / 2
  const stackClass = onRightHalf
    ? `${overlayCss.stack} ${overlayCss.stackLeft}`
    : `${overlayCss.stack} ${overlayCss.stackRight}`
  const stackStyle: React.CSSProperties = onRightHalf
    ? {
      left: Math.max(8, a.x - BUBBLE_TO_MODEL - BUBBLE_MAX_W),
      bottom,
      width: BUBBLE_MAX_W,
    }
    : {
      right: Math.max(8, viewport.w - a.x - BUBBLE_TO_MODEL - BUBBLE_MAX_W),
      bottom,
      width: BUBBLE_MAX_W,
    }

  return (
    <div className={overlayCss.overlayRoot}>
      {hasBubbles && <canvas ref={canvasRef} className={overlayCss.overlayCanvas} aria-hidden="true" />}
      <div className={stackClass} style={stackStyle}>
        {ordered.map((m, i) => (
          <Bubble
            key={m.id}
            msg={m}
            indexFromNewest={i}
            fading={fading.has(m.id)}
            onFadeDone={onFadeDone}
            trailSide={onRightHalf ? 'right' : 'left'}
          />
        ))}
      </div>
    </div>
  )
}
