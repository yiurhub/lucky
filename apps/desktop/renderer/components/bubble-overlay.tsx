import React, { useCallback, useEffect, useReducer, useRef } from 'react';
import { Bubble, type BubbleMessage } from '@renderer/chat/bubble';
import { CHAT_LIMITS } from '@renderer/core/config';
import overlayCss from './bubble-overlay.module.css';

// Mirror of BubbleMessage. Tool calls arrive as their own {id, text}
// bubble (text = tool name, then name + result) and render through the
// same path as prose — no special fields needed here.
type BubbleMsg = BubbleMessage;

interface Anchor {
  /** Model head x in the overlay window's client coords. */
  x: number;
  /** Model head y in the overlay window's client coords. */
  y: number;
}

const BUBBLE_HEAD_GAP_PX = 8;
/** Settled-turn retention: once the stream ends (ai-end), every live
 * bubble is force-destroyed after this window — same budget as a
 * cap-evicted stale bubble. */
const BUBBLE_FADE_AFTER_AI_END_MS = 3_000;
/** How long a cap-evicted bubble stays on screen (Enhancement 3): it
 *  leaves the active set the moment the 4th bubble arrives, holds here
 *  for its exit window, then hands to the standard fade pipeline. */
const BUBBLE_EVICTED_DISPLAY_MS = 3_000;

interface OverlayState {
  bubbles: BubbleMsg[];
  fading: Set<string>;
  /** Ids evicted by the stack cap, mid display-window. Distinct from
   *  `fading` so the ai-end grace can't cut their hold short. */
  evicted: Set<string>;
  anchor: Anchor | null;
}

type OverlayAction =
  | { type: 'set-messages'; next: BubbleMsg[] }
  | { type: 'set-anchor'; anchor: Anchor | null }
  | { type: 'mark-fading'; ids: string[] }
  | { type: 'expire-evicted'; id: string }
  | { type: 'purge-evicted' }
  | { type: 'drop-faded'; id: string };

function overlayReducer(state: OverlayState, action: OverlayAction): OverlayState {
  switch (action.type) {
    case 'set-messages': {
      // Cap ownership lives HERE (Enhancement 2): the pet pushes the whole
      // round; the overlay keeps the newest CHAT_LIMITS.maxVisible entries
      // as the active set and evicts the rest immediately — removed from
      // the active list, held aside for their exit window.
      //
      // Departure bookkeeping, three ways:
      //   - cap pressure (in payload, beyond the slice) → `evicted`,
      //     timed teardown by the hold-timer effect below;
      //   - round end (absent from the payload entirely) → `fading`,
      //     the existing anime.js exit → drop-faded pipeline;
      //   - already departing → untouched, keeps its lane.
      const cappedAll = action.next.slice(-CHAT_LIMITS.maxVisible);
      const nextIds = new Set(action.next.map((m) => m.id));
      const held = state.bubbles.filter((m) => state.fading.has(m.id) || state.evicted.has(m.id));
      const departing = new Set<string>([...state.fading, ...state.evicted]);
      // An id that's mid-departure must not re-enter the active set even
      // if the payload carries it again (a thinking phase reopening or a
      // peer resuming would otherwise duplicate its React key).
      const capped = cappedAll.filter((m) => !departing.has(m.id));
      const cappedIds = new Set(capped.map((m) => m.id));
      const newlyEvicted = action.next.filter((m) => !cappedIds.has(m.id) && !departing.has(m.id));
      const fading = new Set(state.fading);
      const evicted = new Set(state.evicted);
      for (const m of newlyEvicted) evicted.add(m.id);
      // Round transition: previous actives absent from the payload
      // entirely fade via the standard pipeline.
      const toFade = state.bubbles.filter(
        (m) => !nextIds.has(m.id) && !state.fading.has(m.id) && !state.evicted.has(m.id)
      );
      for (const m of toFade) fading.add(m.id);
      // Array order = render priority after reverse(): actives last so
      // the newest active lands indexFromNewest 0 (owns the trail);
      // departures sit in the upper, dimmer slots.
      return {
        ...state,
        bubbles: [...held, ...newlyEvicted, ...capped],
        fading,
        evicted,
      };
    }
    case 'set-anchor':
      return { ...state, anchor: action.anchor };
    case 'mark-fading': {
      // Intersect with currently-rendered ids: callers snapshot refs that
      // can be one batch behind a concurrent purge/drop, and a fading
      // entry without a rendered bubble would linger forever — blocking
      // that id from ever re-entering the active set.
      const rendered = new Set(state.bubbles.map((m) => m.id));
      const fading = new Set(state.fading);
      let changed = false;
      for (const id of action.ids) {
        if (!rendered.has(id) || fading.has(id)) continue;
        fading.add(id);
        changed = true;
      }
      if (!changed) return state;
      return { ...state, fading };
    }
    case 'expire-evicted': {
      // Display window over — hand the bubble to the standard fade
      // pipeline (anime.js exit → onFadeDone → drop-faded unmounts it).
      if (!state.evicted.has(action.id)) return state;
      const evicted = new Set(state.evicted);
      evicted.delete(action.id);
      const fading = new Set(state.fading);
      fading.add(action.id);
      return { ...state, evicted, fading };
    }
    case 'purge-evicted': {
      // Stream ended — the whole round is leaving, so no hold may pin a
      // node past this point (leak valve for timers lost to throttling).
      if (state.evicted.size === 0) return state;
      return {
        ...state,
        bubbles: state.bubbles.filter((m) => !state.evicted.has(m.id)),
        evicted: new Set<string>(),
      };
    }
    case 'drop-faded': {
      const fading = new Set(state.fading);
      fading.delete(action.id);
      return {
        ...state,
        bubbles: state.bubbles.filter((b) => b.id !== action.id),
        fading,
      };
    }
    default:
      return state;
  }
}

/** Bubble overlay window — click-through, paints the chat bubble stack
 *  above the pet's head. The pet window is the source of truth and
 *  pushes the render-ready bubble list + head anchor (already in the
 *  overlay's own client coords) via IPC. Owns NO state of its own —
 *  except departure bookkeeping: the stack cap (Enhancement 2) and the
 *  evicted bubbles' 3s display window (Enhancement 3) live here, so a
 *  cap-evicted bubble leaves the active set immediately but stays on
 *  screen for its exit window before full teardown. */
export function BubbleOverlay(): React.JSX.Element {
  const [state, dispatch] = useReducer(overlayReducer, {
    bubbles: [],
    fading: new Set<string>(),
    evicted: new Set<string>(),
    anchor: null,
  });
  const { bubbles, fading, evicted, anchor } = state;

  // Refs so the 5s `bubble:ai-end` grace callback always reads live
  // state — a closure snapshot would be stale by the time the timer
  // fires.
  const bubblesRef = useRef(bubbles);
  bubblesRef.current = bubbles;
  const fadingRef = useRef(fading);
  fadingRef.current = fading;
  // Fullscreen transparent WebGL surface pinned to the bottom of the window.
  // On this machine the ANGLE backend is pinned to GL/WGL (the AMD iGPU's
  // D3D11 path crashes); under WGL only windows that own a WebGL surface get
  // composited by the DWM — the Live2D pet proves it (its stage canvas
  // composites). A pure-DOM transparent overlay paints nothing. So the
  // overlay hosts its own 1px-clear WebGL canvas, mimicking the pet's stage,
  // purely to pull the window into the composited path. No visible output.
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl =
      (canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true }) as WebGLRenderingContext | null) ??
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return;
    const fit = (): void => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(2, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.max(2, Math.floor(window.innerHeight * dpr));
    };
    fit();
    window.addEventListener('resize', fit);
    let raf = 0;
    const loop = (): void => {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      window.removeEventListener('resize', fit);
      cancelAnimationFrame(raf);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  useEffect(() => {
    const offMsg = window.lucky.events.on('bubble:messages', (p) => {
      if (!Array.isArray(p)) return;
      dispatch({ type: 'set-messages', next: p as BubbleMsg[] });
    });
    const offAnchor = window.lucky.events.on('bubble:anchor', (p) => {
      const a = p as Partial<Anchor>;
      if (a && typeof a.x === 'number' && typeof a.y === 'number') {
        dispatch({ type: 'set-anchor', anchor: { x: a.x, y: a.y } });
      }
    });
    // After a grace period we mark every currently-live bubble as
    // fading — the conversation is "done" from the user's perspective,
    // so the stack clears itself instead of hanging around. The grace
    // gives them a few seconds to read the final reply.
    //
    // Evicted hold release: stream end also tears down any bubble still
    // inside its 3s cap-eviction window — nothing may outlive the round
    // it belonged to (leak valve; the per-bubble timers below normally
    // fire first).
    const offAiEnd = window.lucky.events.on('bubble:ai-end', () => {
      window.setTimeout(() => {
        dispatch({ type: 'purge-evicted' });
        const live = bubblesRef.current.filter((m) => !fadingRef.current.has(m.id));
        if (live.length === 0) return;
        dispatch({ type: 'mark-fading', ids: live.map((m) => m.id) });
      }, BUBBLE_FADE_AFTER_AI_END_MS);
    });
    // Signal readiness AFTER the listeners above are wired, so main's replay
    // of any content that arrived during this lazy window's load is delivered
    // to us instead of racing a not-yet-registered listener.
    void window.lucky.bubble.ready();
    return () => {
      offMsg();
      offAnchor();
      offAiEnd();
    };
  }, []);

  // Eviction display windows (Enhancement 3): one explicit timer per
  // evicted id, started at the eviction moment. When it expires the
  // bubble hands to the standard fade pipeline (anime.js exit →
  // drop-faded unmount). Timers are cleared on membership change or
  // unmount; under `prefers-reduced-motion` Bubble's fade effect
  // unmounts immediately, so the window only bounds how long a frozen
  // bubble can linger, never blocks teardown.
  const expireEvicted = useCallback((id: string) => {
    dispatch({ type: 'expire-evicted', id });
  }, []);
  const evictedKey = [...evicted].sort().join('\n');
  useEffect(() => {
    if (evicted.size === 0) return;
    const timers = new Map<string, number>();
    for (const id of evicted) {
      timers.set(
        id,
        window.setTimeout(() => expireEvicted(id), BUBBLE_EVICTED_DISPLAY_MS)
      );
    }
    return () => {
      for (const t of timers.values()) window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key = set membership; identity churn from unrelated renders must not restart holds
  }, [evictedKey, expireEvicted]);

  // Exit removal is per-bubble: each Bubble's anime.js exit calls this on
  // completion, so the element is unmounted precisely when its animation
  // ends (no opacity:0 ghosts, no central fade timer to keep in sync).
  const onFadeDone = useCallback((id: string) => {
    dispatch({ type: 'drop-faded', id });
  }, []);

  // Newest first so the flex column-reverse lands the newest at the
  // bottom (nearest the head) and older bubbles rise upward. The slice
  // bounds the render list to the active cap plus the departing bubbles
  // still inside their exit windows (fading + evicted) — nothing renders
  // twice because ids are unique across the three groups.
  const departingCount = fading.size + evicted.size;
  const ordered = bubbles.slice(-(CHAT_LIMITS.maxVisible + departingCount)).reverse();

  // NOTE: no early return here — the WebGL canvas below must stay mounted
  // even with zero bubbles so this window stays on the composited path.

  // Fallback anchor: the pet hasn't pushed one yet (still loading, no
  // model, or the poll gave up).
  const a = anchor ?? { x: window.innerWidth / 2, y: window.innerHeight * 0.4 };

  const bottom = Math.max(BUBBLE_HEAD_GAP_PX, window.innerHeight - a.y + BUBBLE_HEAD_GAP_PX);

  // Stack sits on the OPPOSITE side of the model so it never covers
  // the character.
  const BUBBLE_MAX_W = 280;
  const BUBBLE_TO_MODEL = 30;
  const onRightHalf = a.x >= window.innerWidth / 2;
  const stackClass = onRightHalf
    ? `${overlayCss.stack} ${overlayCss.stackLeft}`
    : `${overlayCss.stack} ${overlayCss.stackRight}`;
  const stackStyle: React.CSSProperties = onRightHalf
    ? {
        left: Math.max(8, a.x - BUBBLE_TO_MODEL - BUBBLE_MAX_W),
        bottom,
        width: BUBBLE_MAX_W,
      }
    : {
        right: Math.max(8, window.innerWidth - a.x - BUBBLE_TO_MODEL - BUBBLE_MAX_W),
        bottom,
        width: BUBBLE_MAX_W,
      };

  return (
    <div className={overlayCss.overlayRoot}>
      <canvas ref={canvasRef} className={overlayCss.overlayCanvas} aria-hidden="true" />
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
  );
}
