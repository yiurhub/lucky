// Reasoning-effort slider — dsh's per-model effort stops on the system range
// control. The caller passes no stops when the model reports none, and the
// row renders nothing rather than inventing a level.

import { memo, useEffect, useRef, useState } from 'react'
import { animate } from 'animejs'
import { Icon } from '@lucky/ui-primitives'
import css from '../general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

export interface EffortStop {
  value: string
  label: string
  description: string
}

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
   *  lights up. */
  defaultId?: string
}): React.JSX.Element {
  const stops = levels ?? []
  const [helpOpen, setHelpOpen] = useState(false)
  const found = stops.findIndex(s => s.value === value)
  const idx = Math.max(0, found >= 0 ? found : stops.findIndex(s => s.value === defaultId))
  const active = stops[idx] ?? stops[0]
  const maxIdx = Math.max(0, stops.length - 1)
  const pct = maxIdx === 0 ? 100 : (idx / maxIdx) * 100
  const labelRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = labelRef.current
    if (!el) return
    const tween = animate(el, { opacity: [0.4, 1], translateY: [3, 0], duration: 180, ease: 'outQuad' })
    return () => { tween.pause() }
  }, [active.value])

  if (stops.length === 0) return <></>

  return (
    <div className={m('effort-uc-panel')}>
      <div className={m('effort-uc-header')}>
        <span className={m('effort-uc-title')}>
          <span className={m('effort-uc-title-dim')}>推理等级</span>
          <span ref={labelRef} key={active.value} className={m('effort-uc-title-accent')}>{active.label}</span>
        </span>
        <button
          type="button"
          className={m(`effort-uc-help${helpOpen ? ' is-open' : ''}`)}
          onClick={() => { setHelpOpen(v => !v) }}
          aria-label="Effort levels"
          aria-expanded={helpOpen}
        >
          <Icon name="info" size={12} />
        </button>
      </div>

      <input
        type="range"
        className={m('effort-uc-slider')}
        min={0}
        max={maxIdx}
        step={1}
        value={idx}
        style={{ '--effort-pct': `${pct}%` } as React.CSSProperties}
        aria-label="reasoning effort"
        aria-valuetext={active.label}
        onChange={(e) => {
          onChange(stops[Number(e.currentTarget.value)].value)
        }}
      />
      <div className={m('effort-uc-labels')} aria-hidden>
        {stops.map((stop, i) => (
          <span key={stop.value} className={m(`effort-uc-label${i === idx ? ' is-on' : ''}`)}>{stop.label}</span>
        ))}
      </div>

      {helpOpen ? (
        <ul className={m('effort-uc-help-list')}>
          {stops.map(stop => (
            <li key={stop.value} className={stop.value === active.value ? 'is-active' : undefined}>
              <span className={m('effort-uc-help-name')}>{stop.label}</span>
              <span className={m('effort-uc-help-desc')}>{stop.description}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
})
