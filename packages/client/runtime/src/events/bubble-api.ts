// Bubble facade. app.tsx bridges the chat:ai-start / ai-token /
// ai-bubble-end / ai-end events emitted here into the chat store; this
// module is the single producer of that sequence.
//
// Streaming:
//   const w = bubble.open();  w.push(token); …  w.close();  bubble.done();
// One-shot:  bubble.show(text);  bubble.done();

import { bus } from './event-bus'

// 'text' is the only kind that renders live streaming content. 'tool' and
// 'thinking' ride the text channel so a tool execution or thinking chunk
// shows up as a visible bubble alongside the assistant reply — without
// this, a tool-only turn or a long bash call renders nothing and the user
// reads it as "the conversation ended". 'delegate' creates a per-peer
// bubble inside a delegate card (multi-agent streaming).
export type BubbleKind = 'text' | 'tool' | 'thinking' | 'delegate'

// Surface routing. chatState is shared across the pet and console windows
// (one state machine per window; each OS window keeps its own copy), and the
// `chat:ai-*` / `chat:delegate-*` bus events feed the shared chatState. If
// a console / agent-panel turn is allowed to emit those events, the pet
// window's chatState accumulates the console turn's text — when the user
// switches back to the pet surface, the push effect renders that text as
// pet bubbles (the "ask reply landed in the pet overlay" bug).
//
// The facade is the single producer of these events, so it owns the surface
// gate. `currentSurface` mirrors chatState.surface; the only writer to that
// field is the `chat:set-surface` listener mounted below. The pet path
// (sse-client.sendMessage) and the console path (agents-panel.runStream)
// both surface-tag their turn, so by the time any token hits the facade the
// active surface is known and the right side of the bus lights up.
let currentSurface: 'pet' | 'console' = 'pet'
bus.on('chat:set-surface', (p) => {
  const s = (p as { surface?: unknown } | undefined)?.surface
  if (s === 'pet' || s === 'console') currentSurface = s
})

export interface BubbleWriter {
  readonly kind: BubbleKind
  /** Append text to the current bubble (streaming concat). Empty strings
   *  are ignored. No-op for non-text kinds until they gain rendering. */
  push(text: string): void
  /** Finalize this bubble. A subsequent open() starts a fresh one. */
  close(): void
  /** Abandon this bubble (a newer turn superseded the stream): drop buffered
   *  text without flushing, and emit no boundary for the main text writer. */
  cancel(): void
}

export interface BubbleOpts {
  /** Raw HTML rendered as an animated bubble, bypassing the text stream.
   *  Routes through `chat:anime-bubble` to a standalone AI bubble. */
  anime?: string
  /** Whether the pet's TTS speaks this bubble. One-shot system notices
   *  (cron/task/background results) default to display-only. */
  speak?: boolean
}

/** Minimum gap between streamed text commits (~30 Hz at a 60 Hz panel). The
 *  overlay's markdown render, layout and transparent-window paint all run per
 *  commit, so deltas inside the window accumulate into one update — dsh's
 *  conversation stream crosses paint frames for the same reason. */
export const STREAM_FLUSH_INTERVAL_MS = 32

export interface StreamCoalescerOptions {
  intervalMs?: number
  now?: () => number
  requestFrame?: (cb: (time: number) => void) => number
  cancelFrame?: (handle: number) => void
}

export interface StreamCoalescer {
  /** Buffer a delta; schedules a frame only when none is pending. */
  push(text: string): void
  /** Emit whatever is buffered right now (bubble boundary / turn end). */
  flush(): void
  /** Drop buffered text and the pending frame without emitting (teardown). */
  cancel(): void
}

/** Coalesce streaming deltas into time-paced emits. The first delta of an idle
 *  stream lands on the next frame; later deltas wait out the interval so a
 *  token burst collapses into one update while a slow stream stays per-frame. */
export function createStreamCoalescer(
  emit: (text: string) => void,
  opts: StreamCoalescerOptions = {},
): StreamCoalescer {
  const intervalMs = opts.intervalMs ?? STREAM_FLUSH_INTERVAL_MS
  const now = opts.now ?? (() => performance.now())
  const requestFrame = opts.requestFrame ?? ((cb: (time: number) => void) => requestAnimationFrame(cb))
  const cancelFrame = opts.cancelFrame ?? ((handle: number) => { cancelAnimationFrame(handle) })
  let pending = ''
  let frame = 0
  let lastEmit = Number.NEGATIVE_INFINITY
  const run = (time?: number): void => {
    frame = 0
    if (pending === '') return
    const at = time ?? now()
    if (at - lastEmit < intervalMs) {
      frame = requestFrame(run)
      return
    }
    const text = pending
    pending = ''
    lastEmit = at
    emit(text)
  }
  return {
    push(text: string): void {
      if (!text) return
      pending += text
      if (frame === 0) frame = requestFrame(run)
    },
    flush(): void {
      if (frame !== 0) {
        cancelFrame(frame)
        frame = 0
      }
      if (pending === '') return
      const text = pending
      pending = ''
      lastEmit = now()
      emit(text)
    },
    cancel(): void {
      if (frame !== 0) {
        cancelFrame(frame)
        frame = 0
      }
      pending = ''
    },
  }
}

function writer(kind: BubbleKind, agent: string | null = null, opts: BubbleOpts = {}): BubbleWriter {
  // Surface gate. The settings / agent-panel turn already patches its own
  // thread via PanelPart parts (see agents-panel.runStream), so the facade
  // is dead weight there — drop the chat:ai-* emits entirely to keep the
  // pet window's shared chatState from being polluted.
  if (currentSurface !== 'pet') {
    return { kind, push() {}, close() {}, cancel() {} }
  }
  // 'text' is the home agent's bubble (single linear stream, ai-* events).
  // 'tool' and 'thinking' ride the same channel — pushing `🔧 ${name}…`
  // into a text bubble means the user sees activity mid-turn instead of a
  // frozen "the conversation ended" overlay. 'delegate' is the only other
  // kind with a real path: per-peer bubbles inside a delegate card.
  if (kind === 'delegate') {
    if (!agent) return { kind, push() {}, close() {}, cancel() {} }
    bus.emit('chat:delegate-start', { agent })
    const tokens = createStreamCoalescer((text) => { bus.emit('chat:delegate-token', { agent, text }) })
    return {
      kind,
      push: (text: string) => { tokens.push(text) },
      close: () => {
        tokens.flush()
        bus.emit('chat:delegate-bubble-end', { agent })
      },
      cancel: () => {
        tokens.cancel()
        // Still release the peer buffer so a superseded turn's peer bubble
        // does not linger in the next turn's stack.
        bus.emit('chat:delegate-bubble-end', { agent })
      },
    }
  }
  if (kind !== 'text') {
    return { kind, push() {}, close() {}, cancel() {} }
  }
  bus.emit('chat:ai-start', { speak: opts.speak === true })
  // Tokens arrive far faster than the display can use them; the coalescer
  // folds them into one time-paced emit so the store, markdown renderer and
  // overlay update at most ~30 times a second, with the tail flushed at close.
  const tokens = createStreamCoalescer((text) => { bus.emit('chat:ai-token', text) })
  return {
    kind,
    push: (text: string) => { tokens.push(text) },
    close: () => {
      tokens.flush()
      bus.emit('chat:ai-bubble-end')
    },
    cancel: () => { tokens.cancel() },
  }
}

export const bubble = {
  /** Open a new bubble and return a writer for streaming content into it. */
  open(kind: BubbleKind = 'text', agent: string | null = null, opts: BubbleOpts = {}): BubbleWriter {
    if (opts.anime) {
      if (currentSurface === 'pet') bus.emit('chat:anime-bubble', { anime: opts.anime })
      return { kind, push() {}, close() {}, cancel() {} }
    }
    return writer(kind, agent, opts)
  },
  /** Open a per-agent bubble for multi-agent streaming. Returns a writer
   *  that streams into a peer-specific bubble (identified by agentName).
   *  The backend tags chunks with `agent` when dispatching to peers. */
  openAgent(agentName: string): BubbleWriter {
    return writer('delegate', agentName)
  },
  /** One-shot: render a complete bubble in one call. No-op for empty text.
   *  A display-only notice rides its own `chat:ai-notice` channel so it never
   *  touches an in-flight turn's stream buffer/placeholder; a spoken one-shot
   *  keeps the streaming writer path. */
  show(text: string, kind: BubbleKind = 'text', opts: BubbleOpts = {}): void {
    if (opts.anime) {
      const w = this.open(kind, null, opts)
      w.close()
      return
    }
    if (!text) return
    if (kind === 'text' && opts.speak !== true) {
      if (text.trim() && currentSurface === 'pet') bus.emit('chat:ai-notice', { text })
      return
    }
    const w = this.open(kind, null, opts)
    w.push(text)
    w.close()
  },
  /** Signal the end of the whole turn/stream: drop a trailing empty
   *  bubble and trigger the overlay's auto-fade. */
  done(): void {
    bus.emit('chat:ai-end')
  },
}
