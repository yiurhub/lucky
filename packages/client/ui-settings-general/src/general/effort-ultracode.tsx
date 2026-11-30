// Effort slider — a reasoning-effort control inset in the 会话与思考 card.
// The thumb snaps to the configured stops (dsh per-model `reasoning.efforts` —
// the caller passes none when the model reports no efforts, and the panel
// renders nothing rather than inventing stops); dragging glides freely and
// snaps on release, clicking the track jumps to the nearest stop. The fill is
// one solid accent bar behind the thumb, no per-pixel effects.

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import css from '../general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

export interface EffortStop {
  value: string
  label: string
  description: string
}

const THUMB_W = 22

export const EffortUltracode = memo(function EffortUltracode({
  value,
  onChange,
  levels,
  defaultId,
}: {
  value: string
  onChange: (v: string) => void
  /** dsh per-model stops (reasoning.efforts + provider-default). Empty =
   *  nothing to render. */
  levels?: EffortStop[]
  /** dsh's model-default effort id — the node the stored "auto" choice
   *  lights up (no synthetic node when dsh reports a default). */
  defaultId?: string
}): React.JSX.Element {
  const stops = levels ?? []
  const maxIdx = stops.length - 1
  const denom = Math.max(1, maxIdx)
  const found = stops.findIndex(s => s.value === value)
  const idx = Math.max(0, found >= 0 ? found : stops.findIndex(s => s.value === defaultId))
  const active = stops[idx] ?? stops[0]
  const isMax = stops.length > 1 && idx === maxIdx

  const trackRef = useRef<HTMLDivElement | null>(null)
  const fillRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const rectRef = useRef<DOMRect | null>(null)
  const dragRef = useRef<{ on: boolean; moved: boolean; downX: number; pointerId: number; x: number; frame: number }>({
    on: false,
    moved: false,
    downX: 0,
    pointerId: -1,
    x: 0,
    frame: 0,
  })
  const idxRef = useRef(idx)
  idxRef.current = idx

  const [helpOpen, setHelpOpen] = useState(false)

  const maxLeft = useCallback((): number => {
    const track = trackRef.current
    return track ? Math.max(0, track.clientWidth - THUMB_W) : 0
  }, [])

  /** Place the thumb at stop `i`; animated unless resizing. */
  const positionThumb = useCallback(
    (i: number, animated: boolean): void => {
      const thumb = thumbRef.current
      if (!thumb) return
      const x = (i / denom) * maxLeft()
      thumb.style.transition = animated ? 'left 0.15s cubic-bezier(0.4, 0, 0.2, 1)' : 'none'
      thumb.style.left = `${x}px`
      if (fillRef.current) fillRef.current.style.width = `${x + THUMB_W / 2}px`
    },
    [denom, maxLeft],
  )

  /** Track rect, cached mid-drag — a live read per pointermove would force a
   *  sync layout between the thumb's `left` writes (read/write thrash over a
   *  multi-thousand-cell grid). */
  const measureTrack = useCallback((): DOMRect | null => {
    const track = trackRef.current
    if (!track) return null
    if (!dragRef.current.on || !rectRef.current) rectRef.current = track.getBoundingClientRect()
    return rectRef.current
  }, [])

  const indexFromX = useCallback(
    (clientX: number): number => {
      const rect = measureTrack()
      if (!rect) return 0
      const ml = Math.max(0, rect.width - THUMB_W)
      const step = ml / denom
      if (step <= 0) return 0
      const x = clientX - rect.left - THUMB_W / 2
      return Math.min(maxIdx, Math.max(0, Math.round(x / step)))
    },
    [denom, maxIdx, measureTrack],
  )

  // Mount + resize: recompute columns and re-seat the thumb without animating.
  // useLayoutEffect so the thumb lands at its stop before first paint.
  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const sync = (): void => {
      // Hidden (display:none) cached panels report 0 width - skip.
      if (track.clientWidth <= 0) return
      if (!dragRef.current.on) positionThumb(idxRef.current, false)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(track)
    return () => { ro.disconnect() }
  }, [positionThumb])

  // External/value change: snap the thumb to the new level (skip while
  // dragging - the pointer owns the thumb until release).
  useEffect(() => {
    if (dragRef.current.on) return
    positionThumb(idx, true)
  }, [idx, positionThumb])

  // ---- pointer gesture: thumb drags, track clicks ----
  const onThumbPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    const thumb = e.currentTarget
    try {
      thumb.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    dragRef.current = { on: true, moved: false, downX: e.clientX, pointerId: e.pointerId, x: e.clientX, frame: 0 }
    rectRef.current = trackRef.current?.getBoundingClientRect() ?? null
    thumb.style.transition = 'none'
    if (fillRef.current) fillRef.current.style.transition = 'none'
  }, [])

  // Drag follows the pointer at frame rate: events only record the x and
  // schedule one rAF write, so a high-frequency mouse coalesces instead of
  // paying a style+layout pass per event.
  const onThumbPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const drag = dragRef.current
      if (!drag.on) return
      if (!drag.moved && Math.abs(e.clientX - drag.downX) < 3) return
      drag.moved = true
      drag.x = e.clientX
      if (drag.frame) return
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0
        const thumb = thumbRef.current
        const rect = measureTrack()
        if (!thumb || !rect) return
        const ml = Math.max(0, rect.width - THUMB_W)
        const x = Math.min(ml, Math.max(0, drag.x - rect.left - THUMB_W / 2))
        thumb.style.transition = 'none'
        thumb.style.left = `${x}px`
        if (fillRef.current) fillRef.current.style.width = `${x + THUMB_W / 2}px`
      })
    },
    [measureTrack],
  )

  const commitStop = useCallback(
    (next: number): void => {
      if (fillRef.current) fillRef.current.style.transition = ''
      positionThumb(next, true)
      const lv = stops.at(next)
      if (lv && lv.value !== value) onChange(lv.value)
    },
    [stops, value, onChange, positionThumb],
  )

  const onThumbPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const drag = dragRef.current
      if (!drag.on) return
      drag.on = false
      if (drag.frame) {
        cancelAnimationFrame(drag.frame)
        drag.frame = 0
      }
      try {
        thumbRef.current?.releasePointerCapture(drag.pointerId)
      } catch {
        /* ignore */
      }
      commitStop(indexFromX(e.clientX))
    },
    [indexFromX, commitStop],
  )

  const onTrackPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      // Click on the track (not the thumb) jumps to the nearest stop.
      if (e.target === thumbRef.current) return
      e.preventDefault()
      commitStop(indexFromX(e.clientX))
    },
    [indexFromX, commitStop],
  )

  // Keyboard: arrows clamp at the ends rather than wrapping.
  const cycle = useCallback(
    (dir: 'left' | 'right'): void => {
      const next = dir === 'right' ? Math.min(maxIdx, idx + 1) : Math.max(0, idx - 1)
      const lv = stops.at(next)
      if (lv) onChange(lv.value)
    },
    [idx, maxIdx, stops, onChange],
  )

  // Nothing to render when the model reports no stops — but only after every
  // hook has run, so the hook order stays stable across renders.
  if (stops.length === 0) return <></>

  return (
    <div
      ref={panelRef}
      className={m(`effort-uc-panel${isMax ? ' is-max' : ''}`)}
      role="slider"
      aria-label="reasoning effort"
      aria-valuemin={0}
      aria-valuemax={maxIdx}
      aria-valuenow={idx}
      aria-valuetext={active.label}
      tabIndex={0}
      onKeyDown={(e) => {
        if ((e.altKey && (e.key === ',' || e.key === '<')) || e.key === 'ArrowLeft') {
          e.preventDefault()
          cycle('left')
        } else if ((e.altKey && (e.key === '.' || e.key === '>')) || e.key === 'ArrowRight') {
          e.preventDefault()
          cycle('right')
        }
      }}
    >
      <div className={m('effort-uc-header')}>
        <div className={m('effort-uc-title')}>
          {/* dsh's own name for this control (`menu.effort`); its client
              bundle is not importable, so the rule is mirrored, not invented. */}
          <span className={m('effort-uc-title-dim')}>推理等级</span>{' '}
          <span className={m('effort-uc-label-slot')}>
            <span key={active.value} className={m(`effort-uc-title-accent${isMax ? ' is-max' : ''}`)}>
              {active.label}
            </span>
          </span>
        </div>
        <button
          type="button"
          className={m(`effort-uc-help${helpOpen ? ' is-open' : ''}`)}
          onClick={() => { setHelpOpen(v => !v) }}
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
          <div ref={fillRef} className={m('effort-uc-fill')} aria-hidden="true" />
          {stops.map((lv, i) =>
            i === 0 || i === maxIdx || isMax ? null : (
              <span
                key={lv.value}
                className={m('effort-uc-dot')}
                style={{ left: `calc((100% - ${THUMB_W}px) * ${i / denom} + ${THUMB_W / 2}px)` }}
                aria-hidden="true"
              />
            ),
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
  )
})
