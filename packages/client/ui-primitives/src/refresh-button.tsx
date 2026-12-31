// Shared refresh action for data-backed console pages — one square ghost
// button, one glyph, one busy spinner so every page reads the same.

import { Button } from './controls.js'
import { Icon } from './icon.js'

export interface RefreshButtonProps {
  /** Accessible name and tooltip, e.g. "刷新". */
  label: string
  /** Accessible name and tooltip while busy; defaults to `label`. */
  busyLabel?: string
  /** Refresh in flight — disables the button and spins the glyph. */
  busy?: boolean
  disabled?: boolean
  className?: string
  onClick?: () => void
}

export function RefreshButton({
  label,
  busyLabel,
  busy = false,
  disabled = false,
  className,
  onClick,
}: RefreshButtonProps): React.JSX.Element {
  const name = busy ? (busyLabel ?? label) : label
  return (
    <Button
      variant="ghost"
      iconOnly
      className={className}
      aria-label={name}
      title={name}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      onClick={onClick}
    >
      <Icon name="refresh" size={12} className={`ui-refresh-glyph${busy ? ' is-busy' : ''}`} />
    </Button>
  )
}
