// Shared loading indicator: a small ring spinner for busy buttons, loading
// placeholders and inline status labels. Decorative by default — the
// surrounding control carries the accessible name and aria-busy; pass
// `label` when the spinner is the only loading cue.

import type { CSSProperties } from 'react'
import css from './loading-indicator.module.css'

export interface LoadingIndicatorProps {
  /** Outer diameter in px; omit for the kit default defined by the primitive stylesheet. */
  size?: number
  /** Accessible name when the indicator stands alone; omit when a neighbouring label already says what is loading. */
  label?: string
  className?: string
}

export function LoadingIndicator({
  size,
  label,
  className,
}: LoadingIndicatorProps): React.JSX.Element {
  return (
    <span
      className={[css.spinner, className].filter(Boolean).join(' ')}
      data-loading-indicator=""
      role={label === undefined ? undefined : 'status'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      style={size === undefined ? undefined : { '--ui-loading-size': `${size}px` } as CSSProperties}
    />
  )
}
