// Effort Ultracode panel - a reasoning-effort slider inset in the 会话与思考
// card. The thumb snaps to the configured stops (dsh per-model
// `reasoning.efforts` — the caller passes none when the model reports no
// efforts, and the panel renders nothing rather than inventing stops); dragging
// glides freely and snaps on release, clicking the track jumps to the
// nearest stop. At the last stop the pixel field lights up per pixel: a
// column alpha gradient (deep at the Smarter end) revealed right->left —
// and snaps off instantly on any other node. Rendering is pure CSS: each
// pixel's color is static and the breath/reveal run as opacity animations
// (compositor-friendly — no per-pixel style recalc per frame), the drag
// writes the thumb at frame rate off a rect cached at pointer-down.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import css from '../general-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

export interface EffortStop {
  value: string;
  label: string;
  description: string;
}

const THUMB_W = 22;
const ROWS = 5;
const CELL = 5; // 4px pixel + 1px gap -> one column per 5px of track width
const MAX_COLS = 400; // DOM ceiling (~2000px track) — the field must span the
// whole thumb travel so the fill/animation reach the last node

export const EffortUltracode = memo(function EffortUltracode({
  value,
  onChange,
  levels,
  defaultId,
}: {
  value: string;
  onChange: (v: string) => void;
  /** dsh per-model stops (reasoning.efforts + provider-default). Empty =
   *  nothing to render. */
  levels?: EffortStop[];
  /** dsh's model-default effort id — the node the stored "auto" choice
   *  lights up (no synthetic node when dsh reports a default). */
  defaultId?: string;
}): React.JSX.Element {
  const stops = levels ?? [];
  const maxIdx = stops.length - 1;
  const denom = Math.max(1, maxIdx);
  const found = stops.findIndex((s) => s.value === value);
  const idx = Math.max(0, found >= 0 ? found : stops.findIndex((s) => s.value === defaultId));
  const active = stops[idx] ?? stops[0]!;
  const isMax = stops.length > 1 && idx === maxIdx;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const dragRef = useRef<{ on: boolean; moved: boolean; downX: number; pointerId: number; x: number; frame: number }>({
    on: false,
    moved: false,
    downX: 0,
    pointerId: -1,
    x: 0,
    frame: 0,
  });
  const idxRef = useRef(idx);
  idxRef.current = idx;

  const [cols, setCols] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [paused, setPaused] = useState(false);

  // Stable per-pixel breath delays - each pixel breathes on its own random
  // phase. CSS owns the animation; this only staggers the start.
  const breathDelays = useMemo<number[]>(() => {
    const n = cols * ROWS;
    const out: number[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.random() * 2.5;
    return out;
  }, [cols]);

  // The field only rebuilds on resize — the memo'd element array lets every
  // other re-render (value commit, help toggle, pause flip) skip diffing the
  // ~2000 spans (React bails out on identical element references).
  const pixels = useMemo<React.JSX.Element[] | null>(() => {
    if (cols <= 0) return null;
    const colMax = Math.max(1, cols - 1);
    const out: React.JSX.Element[] = new Array(cols * ROWS);
    for (let i = 0; i < out.length; i++) {
      // Column gradient + right->left reveal stagger, computed once per
      // resize; the CSS animations read them.
      const col = i % cols;
      const k = col / colMax;
      out[i] = (
        <span
          key={i}
          className={m('effort-uc-px')}
          style={
            {
              '--px-breath-delay': `${(breathDelays[i] ?? 0).toFixed(2)}s`,
              '--px-alpha-base': (0.05 + 0.95 * k).toFixed(3),
              '--px-reveal-delay': `${Math.round((colMax - col) * 6)}ms`,
            } as React.CSSProperties
          }
        />
      );
    }
    return out;
  }, [cols, breathDelays]);

  const maxLeft = useCallback((): number => {
    const track = trackRef.current;
    return track ? Math.max(0, track.clientWidth - THUMB_W) : 0;
  }, []);

  /** Place the thumb at stop `i`; animated unless resizing. */
  const positionThumb = useCallback(
    (i: number, animated: boolean): void => {
      const thumb = thumbRef.current;
      if (!thumb) return;
      thumb.style.transition = animated ? 'left 0.15s cubic-bezier(0.4, 0, 0.2, 1)' : 'none';
      thumb.style.left = `${(i / denom) * maxLeft()}px`;
    },
    [denom, maxLeft]
  );

  /** Track rect, cached mid-drag — a live read per pointermove would force a
   *  sync layout between the thumb's `left` writes (read/write thrash over a
   *  multi-thousand-cell grid). */
  const measureTrack = useCallback((): DOMRect | null => {
    const track = trackRef.current;
    if (!track) return null;
    if (!dragRef.current.on || !rectRef.current) rectRef.current = track.getBoundingClientRect();
    return rectRef.current;
  }, []);

  const indexFromX = useCallback(
    (clientX: number): number => {
      const rect = measureTrack();
      if (!rect) return 0;
      const ml = Math.max(0, rect.width - THUMB_W);
      const step = ml / denom;
      if (step <= 0) return 0;
      const x = clientX - rect.left - THUMB_W / 2;
      return Math.min(maxIdx, Math.max(0, Math.round(x / step)));
    },
    [denom, maxIdx, measureTrack]
  );

  // Mount + resize: recompute columns and re-seat the thumb without animating.
  // useLayoutEffect so the thumb lands at its stop before first paint.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const sync = (): void => {
      // Hidden (display:none) cached panels report 0 width - skip, or the
      // cols rebuild would recreate every pixel on each switch.
      if (track.clientWidth <= 0) return;
      setCols(Math.min(MAX_COLS, Math.max(1, Math.floor(track.clientWidth / CELL))));
      if (!dragRef.current.on) positionThumb(idxRef.current, false);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(track);
    return () => ro.disconnect();
  }, [positionThumb]);

  // External/value change: snap the thumb to the new level (skip while
  // dragging - the pointer owns the thumb until release).
  useEffect(() => {
    if (dragRef.current.on) return;
    positionThumb(idx, true);
  }, [idx, positionThumb]);

  // Hidden cached panels (display:none wrappers) keep their React tree but
  // must not burn cycles animating invisible pixels: toggle `.is-paused`,
  // which the CSS maps to animation-play-state.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const el = panelRef.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) setPaused(!e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // ---- pointer gesture: thumb drags, track clicks ----
  const onThumbPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    const thumb = e.currentTarget;
    try {
      thumb.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = { on: true, moved: false, downX: e.clientX, pointerId: e.pointerId, x: e.clientX, frame: 0 };
    rectRef.current = trackRef.current?.getBoundingClientRect() ?? null;
    thumb.style.transition = 'none';
  }, []);

  // Drag follows the pointer at frame rate: events only record the x and
  // schedule one rAF write, so a high-frequency mouse coalesces instead of
  // paying a style+layout pass per event.
  const onThumbPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const drag = dragRef.current;
      if (!drag.on) return;
      if (!drag.moved && Math.abs(e.clientX - drag.downX) < 3) return;
      drag.moved = true;
      drag.x = e.clientX;
      if (drag.frame) return;
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0;
        const thumb = thumbRef.current;
        const rect = measureTrack();
        if (!thumb || !rect) return;
        const ml = Math.max(0, rect.width - THUMB_W);
        const x = Math.min(ml, Math.max(0, drag.x - rect.left - THUMB_W / 2));
        thumb.style.transition = 'none';
        thumb.style.left = `${x}px`;
      });
    },
    [measureTrack]
  );

  const commitStop = useCallback(
    (next: number): void => {
      positionThumb(next, true);
      const lv = stops[next];
      if (lv && lv.value !== value) onChange(lv.value);
    },
    [stops, value, onChange, positionThumb]
  );

  const onThumbPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const drag = dragRef.current;
      if (!drag.on) return;
      drag.on = false;
      if (drag.frame) {
        cancelAnimationFrame(drag.frame);
        drag.frame = 0;
      }
      try {
        thumbRef.current?.releasePointerCapture(drag.pointerId);
      } catch {
        /* ignore */
      }
      commitStop(indexFromX(e.clientX));
    },
    [indexFromX, commitStop]
  );

  const onTrackPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      // Click on the track (not the thumb) jumps to the nearest stop.
      if (e.target === thumbRef.current) return;
      e.preventDefault();
      commitStop(indexFromX(e.clientX));
    },
    [indexFromX, commitStop]
  );

  // Keyboard: arrows clamp at the ends rather than wrapping.
  const cycle = useCallback(
    (dir: 'left' | 'right'): void => {
      const next = dir === 'right' ? Math.min(maxIdx, idx + 1) : Math.max(0, idx - 1);
      const lv = stops[next];
      if (lv) onChange(lv.value);
    },
    [idx, maxIdx, stops, onChange]
  );

  // Nothing to render when the model reports no stops — but only after every
  // hook has run, so the hook order stays stable across renders.
  if (stops.length === 0) return <></>;

  return (
    <div
      ref={panelRef}
      className={m(`effort-uc-panel${isMax ? ' is-max' : ''}${paused ? ' is-paused' : ''}`)}
      role="slider"
      aria-label="reasoning effort"
      aria-valuemin={0}
      aria-valuemax={maxIdx}
      aria-valuenow={idx}
      aria-valuetext={active.label}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.altKey && (e.key === ',' || e.key === '<')) {
          e.preventDefault();
          cycle('left');
        } else if (e.altKey && (e.key === '.' || e.key === '>')) {
          e.preventDefault();
          cycle('right');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          cycle('right');
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          cycle('left');
        }
      }}
    >
      <div className={m('effort-uc-header')}>
        <div className={m('effort-uc-title')}>
          <span className={m('effort-uc-title-dim')}>Effort</span>{' '}
          <span className={m('effort-uc-label-slot')}>
            <span key={active.value} className={m(`effort-uc-title-accent${isMax ? ' is-max' : ''}`)}>
              {active.label}
            </span>
          </span>
        </div>
        <button
          type="button"
          className={m(`effort-uc-help${helpOpen ? ' is-open' : ''}`)}
          onClick={() => setHelpOpen((v) => !v)}
          aria-label="Effort levels"
          aria-expanded={helpOpen}
        >
          ?
        </button>
      </div>

      {helpOpen ? (
        <ul className={m('effort-uc-help-list')}>
          {stops.map((lv, i) => (
            <li key={lv.value} className={i === idx ? 'is-active' : undefined}>
              <span className={m('effort-uc-help-name')}>{lv.label}</span>
              <span className={m('effort-uc-help-desc')}>{lv.description}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className={m('effort-uc-track-wrapper')}>
        <div ref={trackRef} className={m('effort-uc-track')} onPointerDown={onTrackPointerDown}>
          <div
            className={m('effort-uc-pixels')}
            style={pixels ? { gridTemplateColumns: `repeat(${cols}, 4px)` } : undefined}
            aria-hidden="true"
          >
            {pixels}
          </div>
          {stops.map((lv, i) =>
            i === 0 || i === maxIdx || isMax ? null : (
              <span
                key={lv.value}
                className={m('effort-uc-dot')}
                style={{ left: `calc((100% - ${THUMB_W}px) * ${i / denom} + ${THUMB_W / 2}px)` }}
                aria-hidden="true"
              />
            )
          )}
          <div
            ref={thumbRef}
            className={m('effort-uc-thumb')}
            title={active.description}
            onPointerDown={onThumbPointerDown}
            onPointerMove={onThumbPointerMove}
            onPointerUp={onThumbPointerUp}
            onPointerCancel={onThumbPointerUp}
          />
        </div>
      </div>
    </div>
  );
});
