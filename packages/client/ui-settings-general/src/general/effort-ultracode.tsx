// Effort Ultracode panel - a reasoning-effort slider inset in the 会话与思考
// card. The thumb snaps to the configured stops (dsh per-model
// `reasoning.efforts` — the caller passes none when the model reports no
// efforts, and the panel renders nothing rather than inventing stops); dragging
// glides freely and snaps on release, clicking the track jumps to the
// nearest stop. At the last stop the pixel field lights up per pixel: a
// column alpha gradient (deep at the Smarter end) revealed right->left —
// and snaps off instantly on any other node. The field is ONE canvas
// repainted per frame — a `fillRect` per lit cell, its alpha a breath off a
// precomputed cosine table, so no per-pixel style is ever recalced — and the
// drag writes the thumb at frame rate off a rect cached at pointer-down.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import css from '@lucky/ui-settings-general/general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export interface EffortStop {
  value: string
  label: string
  description: string
}

const THUMB_W = 22
const ROWS = 5
const CELL = 5 // 4px pixel + 1px gap -> one column per 5px of track width
const TRACK_H = 24 // the track's height, and the field's

/** One breath cycle, in seconds, and that cosine sampled into {@link COS}. */
const BREATH_S = 2.8
/** `cos` at every 1/256 of a cycle. The breath is the frame's only
 *  transcendental — ~2000 calls at 60 Hz on a wide track — and a pixel's exact
 *  phase is invisible, so the curve is sampled once at a resolution no eye can
 *  beat (max error 0.014 opacity, well under the darkest step a pixel shows). */
const COS = new Float32Array(256)
for (let i = 0; i < COS.length; i++) COS[i] = (1 - Math.cos((i / COS.length) * Math.PI * 2)) / 2
/** Breath seconds -> table indices, and the mask that wraps a cycle. A pixel's
 *  phase is stored pre-multiplied, so a frame adds the elapsed time and masks
 *  instead of dividing and calling `cos` per pixel. */
const PHASE_STEP = COS.length / BREATH_S
const PHASE_MASK = COS.length - 1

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
  const t = useT(NS)
  const stops = levels ?? []
  const maxIdx = stops.length - 1
  const denom = Math.max(1, maxIdx)
  const found = stops.findIndex(s => s.value === value)
  const idx = Math.max(0, found >= 0 ? found : stops.findIndex(s => s.value === defaultId))
  const active = stops[idx] ?? stops[0]
  const isMax = stops.length > 1 && idx === maxIdx

  const trackRef = useRef<HTMLDivElement | null>(null)
  const fieldRef = useRef<HTMLCanvasElement | null>(null)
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
  /** The thumb's left edge, in track pixels — the lit field stops there. */
  const thumbXRef = useRef(0)

  const [cols, setCols] = useState(0)
  const [helpOpen, setHelpOpen] = useState(false)
  const [paused, setPaused] = useState(false)
  // A background/minimized window still reports an intersecting panel; the
  // canvas loop must stop on visibility, not only on display:none.
  const [visible, setVisible] = useState(() => !document.hidden)

  // Stable per-pixel breath phases - each pixel breathes on its own random
  // delay. Stored already multiplied into {@link COS} indices and typed, so the
  // draw loop reads an integer and adds instead of scaling a float per pixel.
  const phases = useMemo<Int32Array>(() => {
    const out = new Int32Array(cols * ROWS)
    for (let i = 0; i < out.length; i++) out[i] = Math.floor(Math.random() * 2.5 * PHASE_STEP)
    return out
  }, [cols])
  /** The column gradient, precomputed with the phases — a per-frame `col /
   *  colMax` per column is 400 divisions a frame for a value that never moves. */
  const gradients = useMemo<Float32Array>(() => {
    const out = new Float32Array(Math.max(1, cols))
    const colMax = Math.max(1, cols - 1)
    for (let c = 0; c < cols; c++) out[c] = 0.05 + 0.95 * (c / colMax)
    return out
  }, [cols])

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
      thumbXRef.current = x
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
      // Hidden (display:none) cached panels report 0 width - skip, or the
      // cols rebuild would recreate every pixel on each switch.
      if (track.clientWidth <= 0) return
      // The field spans the thumb's travel, not the whole track: no dot is ever
      // left sitting under or beside the thumb.
      setCols(Math.max(1, Math.floor(Math.max(0, track.clientWidth - THUMB_W) / CELL)))
      if (!dragRef.current.on) positionThumb(idxRef.current, false)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(track)
    return () => { ro.disconnect() }
  }, [positionThumb])

  // The field is drawn, not built: one DOM dot per 4px cell costs a paint per
  // element per frame — thousands on a wide track — where this costs one paint
  // for the whole field. Same pixels, column gradient, per-pixel breath phases
  // and right->left reveal as the CSS it replaces; the lit region ends at the
  // thumb, so dragging off the last node retracts it.
  useEffect(() => {
    const canvas = fieldRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || cols <= 0) return
    const width = cols * CELL - 1
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(width * dpr))
    canvas.height = Math.round(TRACK_H * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const clear = (): void => { ctx.clearRect(0, 0, width, TRACK_H) }
    if (!isMax || paused || !visible) {
      clear()
      return
    }
    // Read once per activation rather than per frame: the token moves with the
    // theme, and a getComputedStyle per frame is the cost this exists to drop.
    // The dot is the accent at alpha = gradient × breath over the track's own
    // fill, which is what the color-mix + opacity it replaces composed to.
    const style = getComputedStyle(canvas)
    const accent = style.getPropertyValue('--lucky-alias-state-business-primary').trim() || style.color
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const colMax = Math.max(1, cols - 1)
    const start = performance.now()
    let frame = 0
    const draw = (now: number): void => {
      const t = (now - start) / 1000
      const lit = Math.max(0, thumbXRef.current)
      // The elapsed time as a table index, once a frame.
      const tick = still ? 0 : Math.round(t * PHASE_STEP)
      clear()
      ctx.fillStyle = accent
      for (let col = 0; col < cols; col++) {
        const x = col * CELL
        if (x >= lit) break
        const reveal = still ? 1 : Math.min(1, (t - (colMax - col) * 0.006) / 0.15)
        if (reveal <= 0) continue
        const base = gradients[col] * reveal
        const row0 = col * ROWS
        for (let row = 0; row < ROWS; row++) {
          const breath = still ? 1 : COS[(tick + phases[row0 + row]) & PHASE_MASK]
          const alpha = base * breath
          if (alpha <= 0.002) continue
          ctx.globalAlpha = alpha
          ctx.fillRect(x, row * CELL, 4, 4)
        }
      }
      ctx.globalAlpha = 1
      if (!still) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame) }
  }, [isMax, paused, visible, cols, phases, gradients])

  // External/value change: snap the thumb to the new level (skip while
  // dragging - the pointer owns the thumb until release).
  useEffect(() => {
    if (dragRef.current.on) return
    positionThumb(idx, true)
  }, [idx, positionThumb])

  useEffect(() => {
    const onVisibility = (): void => { setVisible(!document.hidden) }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { document.removeEventListener('visibilitychange', onVisibility) }
  }, [])

  // Hidden cached panels (display:none wrappers) keep their React tree but
  // must not burn cycles drawing an invisible field: the flag stops the loop
  // and clears the canvas.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const el = panelRef.current
    if (!el) return
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) setPaused(!e.isIntersecting)
    })
    io.observe(el)
    return () => { io.disconnect() }
  }, [])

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
        // The lit field is drawn up to here, so dragging off the last node
        // retracts it with the thumb.
        thumbXRef.current = x
      })
    },
    [measureTrack],
  )

  const commitStop = useCallback(
    (next: number): void => {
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
      className={m(`effort-uc-panel${isMax ? ' is-max' : ''}${paused || !visible ? ' is-paused' : ''}`)}
      role="slider"
      aria-label={t('effort.sliderAria')}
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
          <span className={m('effort-uc-title-dim')}>{t('effort.label')}</span>{' '}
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
          aria-label={t('effort.levelsAria')}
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
          <canvas
            ref={fieldRef}
            className={m('effort-uc-field')}
            style={{ width: `${cols * CELL - 1}px` }}
            aria-hidden="true"
          />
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
