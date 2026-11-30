// Shared chrome for the secondary OS windows (settings, ask, future
// additions). One frosted-glass card filling the window with a
// draggable title row and a body. Drag is JS-driven via useDragWindow
// (not `-webkit-app-region: drag`) so it works on Windows where
// `modal-panel` z-order breaks the native drag region.
//
// When the OS draws its own title bar (frame: true) or no shell wraps the
// document at all (a browser tab has its own chrome), the in-window
// `Titlebar` is suppressed via `showTitlebar={false}` — the body sits
// directly under that chrome without leaving a visual gap.

import type { ReactNode } from 'react'
import { Titlebar } from '@lucky/ui-primitives'

interface Props {
  /** Optional title. Omit for a dot-only titlebar (flyouts that don't
   *  need a label). */
  title?: ReactNode
  /** Optional leading icon (e.g. the Lucky brand icon) in the titlebar. */
  icon?: ReactNode
  aside?: ReactNode
  onClose?: () => void
  /** Extra class on the body — for window-specific styling. */
  bodyClassName?: string
  /** Extra class on the outer card — opt-in only. */
  className?: string
  /** When false, suppress the in-window custom titlebar (used when the
   *  OS already draws a native title bar). Defaults to true. */
  showTitlebar?: boolean
  children: ReactNode
}

export function WindowShell({
  title,
  icon,
  aside,
  onClose,
  bodyClassName,
  className,
  showTitlebar = true,
  children,
}: Props): React.JSX.Element {
  const shellClass = `window-shell${className ? ` ${className}` : ''}${showTitlebar ? '' : ' no-titlebar'}`
  return (
    <div className={shellClass} data-rise>
      {showTitlebar ? <Titlebar title={title} icon={icon} aside={aside} onClose={onClose} /> : null}
      <div className={`window-body${bodyClassName ? ` ${bodyClassName}` : ''}`}>{children}</div>
    </div>
  )
}
