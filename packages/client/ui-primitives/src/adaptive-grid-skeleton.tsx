// Fills the container with complete rows × columns of skeleton cards —
// the count is computed from the measured width AND the height left
// visible inside the surrounding scroll panel, so the placeholder mirrors
// the real grid's footprint and the loading → loaded transition never
// causes a layout jump. Only full rows are rendered, so a lone orphan
// skeleton never bleeds into a second partial row.

import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

interface Options {
  /** Pixel height of one real row (card height + grid gap) — the pitch used
   *  until a row has been rendered and can be measured. */
  rowHeight: number
  min?: number
  max?: number
  /** 'row' variant lists are single-column — width never multiplies
   *  the count. */
  singleColumn?: boolean
  /** How many skeletons divide the room they share. Zones of one panel stack
   *  in a single scroll area: with every zone measuring the whole panel, the
   *  first fills it and the rest render past its edge — the placeholder
   *  becomes the scrollbar the panel was supposed to do without. The first of
   *  N divides by N, the next by N-1, and the last takes what is left. */
  share?: number
  /** Read the row stride off the rendered cells instead of trusting
   *  `rowHeight`. Only for a container whose CHILDREN are the cells — a
   *  composition that wraps them (three groups, each rendering rows of its
   *  own) would measure a group stride that GROWS with the count being
   *  computed, and the loop between the two never settles. */
  measurePitch?: boolean
}

/** Nearest scrolling ancestor of `el`, if any. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.clientHeight > 0) return p
  }
  return null
}

/** How tall the skeleton is allowed to grow: from its own TOP to the panel's
 *  content bottom — the box it has plus the room left below it.
 *
 *  Written as `own.height + contentBottom - own.bottom` because the box IS the
 *  element's current content, so the sum is what the panel can hold from where
 *  the element starts. The `max(0, …)` is the load-bearing half: a skeleton
 *  whose top is already past the panel's bottom (a zone below the fold on a
 *  short window) has no room at all, and must measure as none rather than as
 *  the rows it happens to be showing.
 *
 *  No scroll parent (an unmeasured tree, or a panel that does not scroll) means
 *  the element's own box is the whole answer. */
function fillHeight(el: HTMLElement, own: DOMRect): number {
  const p = scrollParent(el)
  if (!p) return own.height
  const cs = getComputedStyle(p)
  const contentBottom =
    p.getBoundingClientRect().bottom - parseFloat(cs.borderBottomWidth || '0') - parseFloat(cs.paddingBottom || '0')
  return Math.max(0, own.height + contentBottom - own.bottom)
}

/** Vertical stride between one row and the next, as RENDERED.
 *
 *  A caller's constant is a snapshot of a box the stylesheet owns — a card's
 *  padding, a list's gap, a `min-height` — and a snapshot even a few pixels
 *  under the real pitch overflows the panel it was measured to fill. So read
 *  the stride off the rows themselves: child `cols` sits one row below child
 *  0. Falls back to the constant until a second row exists. */
function measuredPitch(el: HTMLElement, cols: number, fallback: number): number {
  const first = el.children.item(0)
  const next = el.children.item(cols)
  if (first === null || next === null) return fallback
  const stride = next.getBoundingClientRect().top - first.getBoundingClientRect().top
  return stride > 0 ? stride : fallback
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
  share = 1,
  measurePitch = false,
}: Options): readonly [number, React.MutableRefObject<HTMLDivElement | null>, number] {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [n, setN] = useState<number>(min)
  /** The room the last measurement found, in px. A composition whose cells are
   *  not a uniform stack (three groups, each with a header and its own rows)
   *  cannot be counted by a row pitch; it does its own arithmetic on this and
   *  ignores the count. */
  const [room, setRoom] = useState<number>(0)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const compute = (): void => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0) return
      // Ask the browser for the resolved track count rather than
      // re-deriving `minmax()` arithmetic: the skeleton wears the real
      // grid's classes, so its own computed style is the ground truth.
      // A non-grid container computes to `none` → one column.
      const tracks = getComputedStyle(el)
        .gridTemplateColumns.split(' ')
        .filter(t => t && t !== 'none').length
      const cols = singleColumn ? 1 : Math.max(1, tracks)
      const room = fillHeight(el, r) / share
      setRoom(room)
      const pitch = measurePitch ? measuredPitch(el, cols, rowHeight) : rowHeight
      // Round DOWN to whole rows only — no orphan on a partial last row. A
      // share too small to hold one row renders none: a placeholder that
      // cannot fit is a scrollbar, not a placeholder.
      const rows = cols * Math.max(0, Math.floor(room / pitch))
      // `min` is a floor for a panel that HAS room, not a licence to overflow
      // one that does not: when the panel cannot hold `min`, what fits wins —
      // otherwise the placeholder itself becomes the scrollbar.
      setN(room < min * pitch ? rows : Math.max(min, Math.min(max, rows)))
    }
    compute()
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    // The panel can change height without the skeleton changing width
    // (a header appears, a tab strip wraps) — watch it too. So can a SIBLING
    // zone grow, which moves this skeleton's fill line without resizing the
    // skeleton itself; the box they share is what moves, so watch that.
    const scroller = scrollParent(el)
    if (scroller) ro.observe(scroller)
    if (el.parentElement) ro.observe(el.parentElement)
    return () => { ro.disconnect() }
  }, [rowHeight, min, max, singleColumn, share, measurePitch])

  return [n, containerRef, room] as const
}

interface Props {
  /** Pixel height of one real row (card height + grid gap). */
  rowHeight: number
  /** Lower / upper bound for sanity. */
  min?: number
  max?: number
  /** Footprint shape: 'card' = the multi-column card grid (default), 'row' =
   *  the single-column plugin-market rows (.hit-list / .hit-card) —
   *  tile + line placeholders instead of a stacked card body. */
  variant?: 'card' | 'row'
  /** Grid container class — pass the real list's own grid class so the
   *  skeleton resolves the same track count and footprint. Defaults to
   *  `.skills-grid` ('card') or `.hit-list` ('row'). */
  className?: string
  /** Per-row `className` override; defaults to `reg-card is-skeleton`
   *  ('card') or `hit-card is-skeleton` ('row'). */
  itemClassName?: string
  /** Stagger between rows in ms; first row gets 0, then +`staggerMs` each. */
  staggerMs?: number
  /** How many skeletons share this panel's room — see `useAdaptiveCount`. */
  share?: number
  /** Optional click-to-skip callback. When provided, rows become
   *  interactive (cursor pointer, role=button) and onClick fires this.
   *  Caller decides what skipping means — abort fetch, show stale
   *  data, etc. */
  onSkip?: () => void
  /** Hover tooltip when onSkip is set; e.g. "点击跳过加载". */
  skipHint?: string
  /** Accessible name announced for the loading region. */
  label?: string
  /** Custom item content (e.g. a preset/icon cell) while keeping the adaptive
   *  grid measurement, neutral skeleton wrapper and stagger. */
  renderItem?: (index: number) => ReactNode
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
  share,
  onSkip,
  skipHint,
  label,
  renderItem,
}: Props): React.JSX.Element {
  const t = useT(NS)
  const row = variant === 'row'
  // This skeleton renders the cells itself, so their stride is the honest
  // pitch — a caller's `rowHeight` is only the seed for the first pass.
  const [n, containerRef] = useAdaptiveCount({
    rowHeight,
    min,
    max,
    singleColumn: row,
    measurePitch: true,
    ...(share ? { share } : {}),
  })
  return (
    <div
      ref={containerRef}
      className={className ?? (row ? 'hit-list' : 'skills-grid')}
      role="status"
      aria-label={label ?? t('adaptive.loading')}
      aria-busy="true"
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
                  e.preventDefault()
                  onSkip()
                }
              },
            }
            : {})}
        >
          {renderItem ? renderItem(i) : row ? (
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
  )
}
