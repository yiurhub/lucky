// Reasoning-effort control — dsh's per-model effort stops as a segmented
// picker. The caller passes no stops when the model reports none, and the
// panel renders nothing rather than inventing a level. Descriptions stay
// behind the `?` toggle so the row itself is one line.

import { memo, useState } from 'react'
import { animate } from 'animejs'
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

  if (stops.length === 0) return <></>

  return (
    <div className={m('effort-uc-panel')}>
      <div className={m('effort-uc-header')}>
        <span className={m('effort-uc-title')}>
          <span className={m('effort-uc-title-dim')}>推理等级</span>
          <span key={active.value} className={m('effort-uc-title-accent')}>{active.label}</span>
        </span>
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

      <div className={m('effort-uc-stops')} role="radiogroup" aria-label="reasoning effort">
        {stops.map((lv) => {
          const selected = lv.value === active.value
          return (
            <button
              key={lv.value}
              type="button"
              role="radio"
              aria-checked={selected}
              className={m(`effort-uc-stop${selected ? ' is-on' : ''}`)}
              title={lv.description}
              onClick={(e) => {
                if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                  animate(e.currentTarget, { scale: [0.96, 1], duration: 240, ease: 'outBack' })
                }
                onChange(lv.value)
              }}
            >
              {lv.label}
            </button>
          )
        })}
      </div>

      {helpOpen ? (
        <ul className={m('effort-uc-help-list')}>
          {stops.map(lv => (
            <li key={lv.value} className={lv.value === active.value ? 'is-active' : undefined}>
              <span className={m('effort-uc-help-name')}>{lv.label}</span>
              <span className={m('effort-uc-help-desc')}>{lv.description}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
})
