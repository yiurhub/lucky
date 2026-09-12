// Fills the container with complete rows × columns of skeleton cards —
// the count is computed from the measured width AND the height left
// visible inside the surrounding scroll panel, so the placeholder mirrors
// the real grid's footprint and the loading → loaded transition never
// causes a layout jump. Only full rows are rendered, so a lone orphan
// skeleton never bleeds into a second partial row.

import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';

interface Options {
  /** Pixel height of one real row (card height + grid gap). */
  rowHeight: number;
  min?: number;
  max?: number;
  /** 'row' variant lists are single-column — width never multiplies
   *  the count. */
  singleColumn?: boolean;
}

/** Nearest scrolling ancestor of `el`, if any. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.clientHeight > 0) return p;
  }
  return null;
}

/** How tall the skeleton is allowed to grow. Its own box is circular
 *  evidence — the box IS its children — so in a scrolling panel a
 *  single-column list measures its own `min` rows and settles there,
 *  leaving the rest of the panel empty. Take the taller of that box and
 *  the panel's visible remainder: growth stops exactly when it has
 *  covered the viewport, so the count never oscillates. */
function fillHeight(el: HTMLElement, own: DOMRect): number {
  const p = scrollParent(el);
  if (!p) return own.height;
  const cs = getComputedStyle(p);
  const contentBottom =
    p.getBoundingClientRect().bottom - parseFloat(cs.borderBottomWidth || '0') - parseFloat(cs.paddingBottom || '0');
  return Math.max(own.height, contentBottom - own.top);
}

/** Measures a container and returns how many complete cells fill it.
 *  Exported so bespoke skeleton compositions (cards whose anatomy the
 *  grid variant can't mirror) reuse the same fill rule instead of
 *  hardcoding a row count. */
export function useAdaptiveCount({
  rowHeight,
  min = 2,
  max = 24,
  singleColumn = false,
}: Options): readonly [number, React.MutableRefObject<HTMLDivElement | null>] {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [n, setN] = useState<number>(min);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const compute = (): void => {
      const r = el.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) return;
      // Ask the browser for the resolved track count rather than
      // re-deriving `minmax()` arithmetic: the skeleton wears the real
      // grid's classes, so its own computed style is the ground truth.
      // A non-grid container computes to `none` → one column.
      const tracks = getComputedStyle(el)
        .gridTemplateColumns.split(' ')
        .filter((t) => t && t !== 'none').length;
      const cols = singleColumn ? 1 : Math.max(1, tracks);
      const rows = Math.max(1, Math.floor(fillHeight(el, r) / rowHeight));
      // Round DOWN to whole rows only — no orphan on a partial last row.
      setN(Math.max(min, Math.min(max, cols * rows)));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    // The panel can change height without the skeleton changing width
    // (a header appears, a tab strip wraps) — watch it too.
    const scroller = scrollParent(el);
    if (scroller) ro.observe(scroller);
    return () => ro.disconnect();
  }, [rowHeight, min, max, singleColumn]);

  return [n, containerRef] as const;
}

interface Props {
  /** Pixel height of one real row (card height + grid gap). */
  rowHeight: number;
  /** Lower / upper bound for sanity. */
  min?: number;
  max?: number;
  /** Footprint shape: 'card' = the multi-column card grid (default), 'row' =
   *  the single-column plugin-market rows (.hit-list / .hit-card) —
   *  tile + line placeholders instead of a stacked card body. */
  variant?: 'card' | 'row';
  /** Grid container class — pass the real list's own grid class so the
   *  skeleton resolves the same track count and footprint. Defaults to
   *  `.skills-grid` ('card') or `.hit-list` ('row'). */
  className?: string;
  /** Per-row `className` override; defaults to `reg-card is-skeleton`
   *  ('card') or `hit-card is-skeleton` ('row'). */
  itemClassName?: string;
  /** Stagger between rows in ms; first row gets 0, then +`staggerMs` each. */
  staggerMs?: number;
  /** Optional click-to-skip callback. When provided, rows become
   *  interactive (cursor pointer, role=button) and onClick fires this.
   *  Caller decides what skipping means — abort fetch, show stale
   *  data, etc. */
  onSkip?: () => void;
  /** Hover tooltip when onSkip is set; e.g. "点击跳过加载". */
  skipHint?: string;
}

/** Loading surface that mirrors the real list's footprint. Pass the real
 *  list's grid class — the skeleton's resolved tracks plus the height left
 *  visible in the surrounding scroll panel drive the count (full rows
 *  only, no orphan), so the transition from skeleton → list never causes a
 *  noticeable size jump, never leaves a lone card on a partial second row
 *  and never leaves the panel half empty. */
export function AdaptiveGridSkeleton({
  rowHeight,
  min,
  max,
  variant = 'card',
  className,
  itemClassName,
  staggerMs = 35,
  onSkip,
  skipHint,
}: Props): React.JSX.Element {
  const row = variant === 'row';
  const [n, containerRef] = useAdaptiveCount({ rowHeight, min, max, singleColumn: row });
  return (
    <div
      ref={containerRef}
      className={className ?? (row ? 'hit-list' : 'skills-grid')}
      role="status"
      aria-label="加载中"
    >
      {Array.from({ length: n }, (_, i) => (
        <div
          key={i}
          className={itemClassName ?? (row ? 'hit-card is-skeleton' : 'reg-card is-skeleton')}
          // Bare bones are decoration — hide them from assistive tech, but
          // keep the row itself when it doubles as a skip button.
          aria-hidden={onSkip ? undefined : true}
          style={
            onSkip
              ? ({ '--row-delay': `${i * staggerMs}ms`, cursor: 'pointer' } as CSSProperties)
              : ({ '--row-delay': `${i * staggerMs}ms` } as CSSProperties)
          }
          {...(onSkip
            ? {
                role: 'button',
                tabIndex: 0,
                onClick: onSkip,
                ...(skipHint ? { title: skipHint } : {}),
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSkip();
                  }
                },
              }
            : {})}
        >
          {row ? (
            <>
              <span className="sk-tile" aria-hidden />
              <span className="sk-lines">
                <span className="sk-line sk-line--head" />
                <span className="sk-line sk-line--id" />
                <span className="sk-line sk-line--foot" />
              </span>
            </>
          ) : (
            <>
              <span className="sk-line sk-line--head" />
              <span className="sk-line sk-line--id" />
              <span className="sk-line sk-line--cmd" />
              <span className="sk-line sk-line--foot" />
            </>
          )}
        </div>
      ))}
    </div>
  );
}
