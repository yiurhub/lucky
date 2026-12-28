// Single list row: label / value / trailing on the main line, hint
// below. Optional `onClick` makes the whole row clickable.

import type { ReactNode } from 'react'

export interface DataRowProps {
  label: ReactNode
  value?: ReactNode
  trailing?: ReactNode
  hint?: ReactNode
  onClick?: () => void
  active?: boolean
  disabled?: boolean
  className?: string
}

export function DataRow({ label, value, trailing, hint, onClick, active, disabled, className }: DataRowProps): React.JSX.Element {
  const interactive = !!onClick && !disabled
  return (
    <div
      className={`ui-data-row${interactive ? ' clickable' : ''}${active ? ' active' : ''}${disabled ? ' disabled' : ''}${className ? ` ${className}` : ''}`}
      onClick={interactive ? onClick : undefined}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={
        interactive
          ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onClick()
            }
          }
          : undefined
      }
    >
      <div className="ui-data-row-main">
        <span className="ui-data-row-label">{label}</span>
        {value ? <span className="ui-data-row-value">{value}</span> : null}
        {trailing ? <div className="ui-data-row-trailing">{trailing}</div> : null}
      </div>
      {hint ? <div className="ui-data-row-hint">{hint}</div> : null}
    </div>
  )
}

/** Dim secondary text inside a label, e.g. "lucky · main" — the
 *  dim part sits in `var(--lucky-alias-label-tertiary)` so the primary text reads
 *  first. Pass as part of a JSX label:
 *  `<DataRow label={<><strong>{name}</strong> <DataRow.Secondary>· {id}</DataRow.Secondary></>} />` */
DataRow.Secondary = function DataRowSecondary({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="ui-data-row-secondary">{children}</span>
}
