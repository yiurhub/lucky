// Fills the container with complete rows × columns of skeleton cards —
// the count is computed from BOTH the measured height and width so the
// placeholder mirrors the real grid's footprint and the loading → loaded
// transition never causes a layout jump. Only full rows are rendered, so
// a lone orphan skeleton never bleeds into a second partial row.

import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';

interface Options {
  /** Pixel height of one real row (card height + grid gap). */
  rowHeight: number;
  /** Pixel minimum width of one real card column (must match the real
   *  grid's `minmax()`). Used to compute the column count from the
   *  container's width; 260 mirrors `.skills-grid`. */
  itemWidth?: number;
  min?: number;
  max?: number;
  /** 'row' variant lists are single-column — width never multiplies
   *  the count. */
  singleColumn?: boolean;
}

/** Measures a parent element and returns how many complete cells fit. */
function useAdaptiveCount({
  rowHeight,
  itemWidth = 260,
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
      const cols = singleColumn ? 1 : Math.max(1, Math.floor((r.width + 10) / (itemWidth + 10)));
      const rows = Math.max(1, Math.floor(r.height / rowHeight));
      // Round DOWN to whole rows only — no orphan on a partial last row.
      setN(Math.max(min, Math.min(max, cols * rows)));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rowHeight, itemWidth, min, max, singleColumn]);

  return [n, containerRef] as const;
}

interface Props {
  /** Pixel height of one real row (card height + grid gap). */
  rowHeight: number;
  /** Lower / upper bound for sanity. */
  min?: number;
  max?: number;
  /** Pixel minimum width of one real card column (must match the real
   *  grid's `minmax()`). 260 mirrors `.skills-grid`. Ignored in the
   *  'row' variant (it is always single-column). */
  itemWidth?: number;
  /** Footprint shape: 'card' = the 2-col card grid (default), 'row' =
   *  the single-column plugin-market rows (.hit-list / .hit-card) —
   *  tile + line placeholders instead of a stacked card body. */
  variant?: 'card' | 'row';
  /** Grid container class — defaults to the shared `.skills-grid` ('card')
   *  or `.hit-list` ('row') so the skeleton's footprint matches the real
   *  list. */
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

/** Loading surface that mirrors the real list's footprint. Call it
 *  with the same container you render real cards in — the measured
 *  height AND width drive the skeleton count (full rows only, no orphan),
 *  so the transition from skeleton → list never causes a noticeable size
 *  jump and never leaves a lone card on a partial second row. */
export function AdaptiveGridSkeleton({
  rowHeight,
  min,
  max,
  itemWidth = 260,
  variant = 'card',
  className,
  itemClassName,
  staggerMs = 35,
  onSkip,
  skipHint,
}: Props): React.JSX.Element {
  const row = variant === 'row';
  const [n, containerRef] = useAdaptiveCount({ rowHeight, itemWidth, min, max, singleColumn: row });
  return (
    <div ref={containerRef} className={className ?? (row ? 'hit-list' : 'skills-grid')}>
      {Array.from({ length: n }, (_, i) => (
        <div
          key={i}
          className={itemClassName ?? (row ? 'hit-card is-skeleton' : 'reg-card is-skeleton')}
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
