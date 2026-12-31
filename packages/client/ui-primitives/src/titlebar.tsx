// Unified frameless-window titlebar for every Lucky OS window.
//
// variant='dialog' (default) — ask/approval popups via WindowShell: JS
// drag (useDragWindow — `-webkit-app-region: drag` breaks under the
// modal-panel z-order) + a single close button.
// variant='standard' — console window: native CSS drag region (keeps
// Windows snap behaviour on the resizable shell) + full
// minimize/maximize/close controls via the preload bridge.

import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { Icon } from './icon'
import { useDragWindow } from './use-drag-window'
import { WindowControls } from './window-controls'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/** The titlebar's own height, on the document root, while one is mounted.
 *  It is padding-driven (a font or zoom change moves it), so it is measured
 *  rather than assumed — anything that has to sit clear of the chrome (the
 *  window toast stack) reads this instead of a magic offset. */
export const TITLEBAR_HEIGHT_VAR = '--ui-titlebar-h'

interface Props {
  /** 'standard' = min/max/close window controls (frameless main shells);
   *  'dialog' = single close button (ask/approval popups). */
  variant?: 'standard' | 'dialog'
  /** Display title. If absent, the titlebar collapses to a small dot
   *  accent (useful for flyouts that don't need a label). */
  title?: ReactNode
  /** Optional leading icon (e.g. the Lucky brand icon). When absent the small
   *  dot accent is shown. */
  icon?: ReactNode
  /** Optional slot to the right of the title but left of the close
   *  button (e.g. status, count). */
  aside?: ReactNode
  onClose?: () => void
  closeLabel?: string
}

/**
 * The `useDragWindow` ref is spread on the outer element only for the
 * dialog variant (JS drag); the close button is marked `data-no-drag`
 * so the drag-start selector in the hook skips it. The standard variant
 * drags via `-webkit-app-region` CSS and the controls container carries
 * `data-no-drag` for symmetry.
 */
export function Titlebar({
  variant = 'dialog',
  title,
  icon,
  aside,
  onClose,
  closeLabel,
}: Props): React.JSX.Element {
  const t = useT(NS)
  const isDialog = variant === 'dialog'
  const dragRef = useDragWindow<HTMLDivElement>(isDialog)
  const chromeRef = useRef<HTMLDivElement | null>(null)
  // Publish the measured height for CSS. Main is told the same number
  // separately (the desktop places the dsh view from it); this copy is for
  // the window's own layout.
  useEffect(() => {
    const el = chromeRef.current
    if (!el) return undefined
    const publish = (): void => {
      document.documentElement.style.setProperty(TITLEBAR_HEIGHT_VAR, `${el.getBoundingClientRect().height}px`)
    }
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(el)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty(TITLEBAR_HEIGHT_VAR)
    }
  }, [])
  // One element, two refs: the hook's own (the dialog variant's JS drag) and
  // this module's for the measurement. Stable, so React does not re-attach it
  // on every render. `RefObject` publishes `current` read-only; the ref it
  // wraps is mutable at runtime, which is what the hook uses it for.
  const attach = useCallback(
    (node: HTMLDivElement | null): void => {
      chromeRef.current = node
      ;(dragRef as { current: HTMLDivElement | null }).current = node
    },
    [dragRef],
  )
  return (
    <div
      ref={attach}
      className={`ui-titlebar${isDialog ? '' : ' ui-titlebar--standard'}`}
      data-drag-handle
    >
      {icon ? (
        <span className="ui-titlebar-icon">{icon}</span>
      ) : (
        <span className="ui-titlebar-dot" aria-hidden="true" />
      )}
      {title ? <div className="ui-titlebar-title">{title}</div> : null}
      {aside ? <div className="ui-titlebar-aside">{aside}</div> : null}
      {isDialog ? (
        onClose ? (
          <button
            type="button"
            className="ui-titlebar-close"
            aria-label={closeLabel ?? t('titlebar.close')}
            title={closeLabel ?? t('titlebar.close')}
            onClick={onClose}
            data-no-drag
          >
            <Icon name="close" size={12} />
          </button>
        ) : null
      ) : (
        <WindowControls />
      )}
    </div>
  )
}
