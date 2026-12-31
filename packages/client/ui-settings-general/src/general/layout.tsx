// Layout primitives for the general settings panel: the macOS-style
// GroupCard frame (icon + title header, hairline-separated rows) and its
// GroupRow entries. Rows are two-column like System Settings: label on
// the left, control (input / dropdown / toggle) right-aligned. `full`
// rows stack instead — label on top, control spanning both columns (the
// 离线模型 download rows). Presentational only — all state lives in the
// orchestrator (../general-panel.tsx).
import { Icon } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { HeartbeatDot } from '@lucky/ui-components/heartbeat-dot.js'
import css from '@lucky/ui-settings-general/general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

// GroupCard status pill tones.
type STATUS_DOTS = 'live' | 'muted' | 'tech'

export function GroupCard({
  icon,
  title,
  hint,
  trailing,
  children,
}: {
  /** Header icon — rendered in a gradient chip, the group's identity. */
  icon: React.ComponentProps<typeof Icon>['name']
  title: React.ReactNode
  hint?: string
  trailing?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className={m('command-card')}>
      <header className={m('command-card-head')}>
        <span className={m('command-card-icon')} aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <div className={m('command-card-titles')}>
          <h2 className={m('command-card-title')}>
            <span className={m('command-card-sparkle')} aria-hidden>
              ✦
            </span>
            {title}
          </h2>
          {hint ? <p className={m('command-card-hint')}>{hint}</p> : null}
        </div>
        {trailing ? <div className={m('command-card-trailing')}>{trailing}</div> : null}
      </header>
      <div className={m('command-card-body')}>{children}</div>
    </section>
  )
}

export function GroupRow({
  label,
  hint,
  status,
  statusTone,
  full,
  children,
}: {
  /** Omitted by a card whose header already names the setting, so the row
   *  does not restate it as a second heading. */
  label?: string
  hint?: string
  status?: string
  statusTone?: STATUS_DOTS
  /** Stacked variant — label on top, control spans both columns. */
  full?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={m(`command-row${full ? ' is-full' : ''}`)}>
      <div className={m('command-row-main')}>
        {label ? <span className={m('command-row-label')}>{label}</span> : null}
        {hint ? <span className={m('command-row-hint')}>{hint}</span> : null}
      </div>
      <div className={m('command-row-right')}>
        {status ? (
          <Tag
            tone={statusTone === 'live' ? 'info' : statusTone === 'tech' ? 'neutral' : 'outline'}
            className={m('command-row-pill')}
          >
            <HeartbeatDot className={m('command-row-pill-dot')} />
            {status}
          </Tag>
        ) : null}
        <div className={m('command-row-control')}>{children}</div>
      </div>
    </div>
  )
}
