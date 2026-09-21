// Modal primitives — the single source of every modal's "open" logic.
//
// `useModalPresence` + `ModalShell` own what every modal shares:
// mount/unmount with a CSS exit transition, backdrop click, focus on
// open, ESC to close, Enter to confirm, and the failure vignette.
// Backdrop click and ESC are one dismissal — both wired straight to
// onClose, with no per-site opt-out, so the pair can never disagree.
// `Modal` is the title/body/confirm sheet built on `ModalShell`; `FormModal`
// renders `ModalShell` directly so it inherits the same open/keys/
// presence instead of re-implementing them. Dismissal is the header close
// button in every case — a footer 取消 that only called onClose was a
// mislabelled close.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icon'
import { Button } from './controls'

/** Mount an overlay one frame before revealing it and keep it mounted
 *  briefly after `open` drops so a CSS exit transition can play before
 *  the node leaves the DOM. Drive enter/exit off `[data-visible]`. */
export function useModalPresence(open: boolean, exitMs = 200): { mounted: boolean; visible: boolean } {
  const [mounted, setMounted] = useState<boolean>(open)
  const [visible, setVisible] = useState<boolean>(false)
  useEffect(() => {
    if (open) {
      setMounted(true)
      const raf = requestAnimationFrame(() => { setVisible(true) })
      return () => { cancelAnimationFrame(raf) }
    }
    setVisible(false)
    const timer = setTimeout(() => { setMounted(false) }, exitMs)
    return () => { clearTimeout(timer) }
  }, [open, exitMs])
  return { mounted, visible }
}

interface ModalShellProps {
  open: boolean
  size?: 'sm' | 'md' | 'lg' | 'inspector'
  onClose: () => void
  /** Enter handler. Omit for read-only shells that must not auto-submit. */
  onConfirm?: () => void
  noEnterSubmit?: boolean
  /** Extra class on the dialog element. */
  shellClassName?: string
  /** Extra class on the backdrop. */
  backdropClassName?: string
  /** `data-phase` on the backdrop — lets caller CSS key transitions off the
   *  save lifecycle (saving/success/error) without a shell variant. */
  backdropDataPhase?: string
  /** Failure state — flashes the inset red edge glow on the dialog card
   *  (`.ui-modal-vignette`) while mounted. */
  error?: boolean
  children: ReactNode
}

/** Shared backdrop + dialog + presence + focus/ESC/Enter — the one
 *  underlying open path for every modal surface. */
export function ModalShell({
  open,
  size = 'md',
  onClose,
  onConfirm,
  noEnterSubmit = false,
  shellClassName,
  backdropClassName,
  backdropDataPhase,
  error = false,
  children,
}: ModalShellProps): React.JSX.Element | null {
  const { mounted, visible } = useModalPresence(open)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  // Stash callbacks in refs so the keydown effect doesn't re-bind on
  // every render — re-binding re-focused the dialog and yanked focus
  // out of inputs the user was typing in.
  const onCloseRef = useRef(onClose)
  const onConfirmRef = useRef(onConfirm)
  onCloseRef.current = onClose
  onConfirmRef.current = onConfirm

  useEffect(() => {
    if (!mounted) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current()
      // Skip auto-repeat (held Enter) so one intent fires confirm once.
      if (e.repeat) return
      // A focused button owns its own Enter — without this the window
      // handler confirms on the same keystroke the button's click
      // dismisses or advances a step, firing both.
      if (e.target instanceof HTMLElement && e.target.closest('button')) return
      if (e.key === 'Enter' && !noEnterSubmit && onConfirmRef.current) onConfirmRef.current()
    }
    // Focus once on mount so Enter lands on confirm; the refs above keep
    // this from re-firing and stealing focus from form inputs.
    dialogRef.current?.focus()
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [mounted, noEnterSubmit])

  if (!mounted) return null
  // Portal to document.body so the overlay escapes any transformed ancestor
  // (e.g. .window-shell[data-rise] entry animation, frosted cards with
  // backdrop-filter) that would otherwise trap `position: fixed` and confine
  // the modal to the panel that opened it. Theme tokens resolve from :root, so
  // the portaled subtree keeps the same styling as an in-tree render.
  return createPortal(
    <div
      className={`ui-modal-backdrop${backdropClassName ? ` ${backdropClassName}` : ''}`}
      data-visible={visible}
      data-phase={backdropDataPhase}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className={`ui-modal ui-modal--${size}${shellClassName ? ` ${shellClassName}` : ''}`}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        data-visible={visible}
        onClick={(e) => { e.stopPropagation() }}
      >
        {error ? <span className="ui-modal-vignette" aria-hidden /> : null}
        {children}
      </div>
    </div>,
    document.body,
  )
}

interface ModalProps {
  open: boolean
  title: ReactNode
  children: ReactNode
  /** Label of the primary action button. */
  confirmLabel?: ReactNode
  /** Variant of the primary action. */
  confirmVariant?: 'primary' | 'danger'
  /** Width — defaults to `md` (~420px). Use `lg` for editor modals that
   *  need a real CodeMirror surface, `inspector` for the wider
   *  shell-header / shell-paper / shell-aside layouts. */
  size?: 'sm' | 'md' | 'lg' | 'inspector'
  /** Render no footer at all — read-only inspectors whose only
   *  affordance is the header close button. */
  hideConfirm?: boolean
  /** Disable Enter-to-confirm when the body has a textarea / CodeMirror
   *  where Enter must produce a newline, not submit. */
  noEnterSubmit?: boolean
  /** Failure state — flashes the dialog vignette (see ModalShell). */
  error?: boolean
  /** `data-phase` on the backdrop for phase-keyed choreography CSS.
   *  Lands on the portaled backdrop — a JSX wrapper around <Modal> is
   *  NOT an ancestor of the portaled overlay and can't key styles. */
  dataPhase?: string
  /** Extra class on the dialog element — the hook a caller needs to pin a
   *  dialog's own size (ModalShell has taken one all along; this passes it). */
  shellClassName?: string
  onConfirm: () => void
  onClose: () => void
}

/** Confirmation sheet. Thin layer over `ModalShell` + a title/body/
 *  footer; the open/keys/presence logic lives in the shell. */
export function Modal({
  open,
  title,
  children,
  confirmLabel = '确认',
  confirmVariant = 'primary',
  size = 'md',
  hideConfirm = false,
  noEnterSubmit = false,
  error,
  dataPhase,
  shellClassName,
  onConfirm,
  onClose,
}: ModalProps): React.JSX.Element | null {
  return (
    <ModalShell
      open={open}
      size={size}
      onClose={onClose}
      onConfirm={onConfirm}
      noEnterSubmit={noEnterSubmit}
      error={error}
      backdropDataPhase={dataPhase}
      {...(shellClassName === undefined ? {} : { shellClassName })}
    >
      <header className="ui-modal-head">
        <h2 className="ui-modal-title">{title}</h2>
        <button type="button" className="ui-modal-close" onClick={onClose} aria-label="关闭">
          <Icon name="close" size={14} />
        </button>
      </header>
      <div className="ui-modal-body">{children}</div>
      {hideConfirm ? null : (
        <div className="ui-modal-actions">
          <Button variant={confirmVariant} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      )}
    </ModalShell>
  )
}
