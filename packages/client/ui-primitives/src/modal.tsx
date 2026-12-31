// Modal primitives — the single source of every modal's open logic.
//
// `useModalPresence` + `ModalShell` own what every modal shares:
// controlled (`open`) / uncontrolled (`defaultOpen`) presence with a CSS exit
// transition, backdrop click, focus trap + restore, nested-layer ownership,
// body scroll lock, Escape to close, Enter to confirm, IME/handled-key safety
// and the failure vignette. `Modal` is the title/body/confirm sheet built on
// `ModalShell`; `FormModal` renders `ModalShell` directly so it inherits the
// same semantics.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icon'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import { Button } from './controls'
import { useControllableState } from './use-controllable-state'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ')

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    el => el.closest('[inert], [hidden]') === null && el.getAttribute('aria-hidden') !== 'true',
  )
}

function restoreFocus(dialog: HTMLElement | null, target: HTMLElement | null): void {
  if (!target || !target.isConnected || target.closest('[inert], [hidden]') !== null) return
  const active = document.activeElement
  const ownsFocus = active === null || active === document.body || active === dialog
    || (dialog !== null && dialog.contains(active))
  if (ownsFocus) target.focus({ preventScroll: true })
}

/* ---- Document-level modal layer + scroll lock ---- */
const modalLayers: symbol[] = []

let scrollLocks = 0
let savedBodyOverflow: string | null = null

function lockBodyScroll(): () => void {
  if (typeof document === 'undefined') return () => {}
  const body = document.body
  if (scrollLocks === 0) {
    savedBodyOverflow = body.style.overflow
    body.style.overflow = 'hidden'
  }
  scrollLocks += 1
  let released = false
  return () => {
    if (released) return
    released = true
    scrollLocks -= 1
    if (scrollLocks === 0) {
      body.style.overflow = savedBodyOverflow ?? ''
      savedBodyOverflow = null
    }
  }
}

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

export interface ModalShellProps {
  /** Controlled open state. Omit for uncontrolled usage with `defaultOpen`. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  size?: 'sm' | 'md' | 'lg' | 'inspector'
  /** Enter handler. Omit for read-only shells that must not auto-submit. */
  onConfirm?: () => void
  noEnterSubmit?: boolean
  /** id of the element labelling the dialog (typically its title). */
  labelledBy?: string
  /** Accessible name when no visible title element exists. */
  ariaLabel?: string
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
  defaultOpen = false,
  onOpenChange,
  size = 'md',
  onConfirm,
  noEnterSubmit = false,
  labelledBy,
  ariaLabel,
  shellClassName,
  backdropClassName,
  backdropDataPhase,
  error = false,
  children,
}: ModalShellProps): React.JSX.Element | null {
  const [openState, setOpenState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const { mounted, visible } = useModalPresence(openState)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const layerRef = useRef<symbol | null>(null)
  if (layerRef.current === null) layerRef.current = Symbol('modal')
  // Stash callbacks in refs so the keydown effect doesn't re-bind on
  // every render — re-binding re-focused the dialog and yanked focus
  // out of inputs the user was typing in.
  const onConfirmRef = useRef(onConfirm)
  const noEnterSubmitRef = useRef(noEnterSubmit)
  onConfirmRef.current = onConfirm
  noEnterSubmitRef.current = noEnterSubmit
  const requestCloseRef = useRef<() => void>(() => {})
  requestCloseRef.current = () => { setOpenState(false) }

  // Return focus to the opener when the dialog closes or unmounts, unless
  // something else (another dialog, an action) already claimed focus.
  useEffect(() => {
    if (openState) {
      const active = document.activeElement
      restoreRef.current = active instanceof HTMLElement && active !== document.body ? active : null
      return
    }
    const target = restoreRef.current
    restoreRef.current = null
    restoreFocus(dialogRef.current, target)
  }, [openState])
  useEffect(() => () => {
    const target = restoreRef.current
    restoreRef.current = null
    restoreFocus(dialogRef.current, target)
  }, [])

  // Body scroll lock while the overlay exists (including the exit transition).
  useEffect(() => {
    if (!mounted) return
    return lockBodyScroll()
  }, [mounted])

  // Only the foreground modal owns Escape/Tab.
  useEffect(() => {
    if (!mounted || !openState) return
    const layer = layerRef.current
    if (layer === null) return
    modalLayers.push(layer)
    return () => {
      const at = modalLayers.lastIndexOf(layer)
      if (at >= 0) modalLayers.splice(at, 1)
    }
  }, [mounted, openState])

  useEffect(() => {
    if (!mounted || !openState) return
    const dialog = dialogRef.current
    if (!dialog) return
    const initial = dialog.querySelector<HTMLElement>('[data-modal-autofocus]') ?? dialog
    initial.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent): void => {
      if (modalLayers[modalLayers.length - 1] !== layerRef.current) return
      // A nested control (Dropdown, SearchableSelect, editor) that handled the
      // key already owns it — never let Escape close both or Enter confirm.
      if (e.defaultPrevented) return
      // Ignore IME composition keystrokes (e.g. Enter committing candidates).
      if (e.isComposing) return
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === 'Escape') {
        if (e.shiftKey) return
        e.preventDefault()
        if (!e.repeat) requestCloseRef.current()
        return
      }
      if (e.key === 'Tab') {
        const items = focusableIn(dialog)
        if (items.length === 0) {
          e.preventDefault()
          dialog.focus()
          return
        }
        const first = items[0]
        const last = items[items.length - 1]
        const active = document.activeElement
        if (e.shiftKey) {
          if (active === first || active === dialog || !dialog.contains(active)) {
            e.preventDefault()
            last.focus()
          }
        } else if (active === last || active === dialog || !dialog.contains(active)) {
          e.preventDefault()
          first.focus()
        }
        return
      }
      // Skip auto-repeat (held Enter) so one intent fires confirm once.
      if (e.repeat) return
      // A focused button owns its own Enter — without this the window
      // handler confirms on the same keystroke the button's click
      // dismisses or advances a step, firing both.
      if (e.target instanceof HTMLElement && e.target.closest('button')) return
      if (e.key === 'Enter' && !noEnterSubmitRef.current && onConfirmRef.current) onConfirmRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [mounted, openState])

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
      onClick={() => { requestCloseRef.current() }}
    >
      <div
        ref={dialogRef}
        className={`ui-modal ui-modal--${size}${shellClassName ? ` ${shellClassName}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : ariaLabel}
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

export interface ModalProps {
  /** Controlled open state. Omit for uncontrolled usage with `defaultOpen`. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  /** Label of the primary action button. */
  confirmLabel?: ReactNode
  /** Variant of the primary action. */
  confirmVariant?: 'primary' | 'danger'
  /** Busy state for the primary action: disables it and shows the loading indicator. */
  confirmLoading?: boolean
  confirmDisabled?: boolean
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
  /** Accessible label of the header close button. */
  closeLabel?: string
  onConfirm?: () => void
}

/** Confirmation sheet. Thin layer over `ModalShell` + a title/body/
 *  footer; the open/keys/presence logic lives in the shell. */
export function Modal({
  open,
  defaultOpen = false,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  confirmVariant = 'primary',
  confirmLoading = false,
  confirmDisabled = false,
  size = 'md',
  hideConfirm = false,
  noEnterSubmit = false,
  error,
  dataPhase,
  shellClassName,
  closeLabel,
  onConfirm,
}: ModalProps): React.JSX.Element | null {
  const t = useT(NS)
  const titleId = useId()
  const [openState, setOpenState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const busy = dataPhase === 'saving'
  const bodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.inert = busy
  }, [busy])
  return (
    <ModalShell
      open={openState}
      onOpenChange={setOpenState}
      size={size}
      onConfirm={onConfirm}
      noEnterSubmit={noEnterSubmit}
      labelledBy={titleId}
      error={error}
      backdropDataPhase={dataPhase}
      {...(shellClassName === undefined ? {} : { shellClassName })}
    >
      <header className="ui-modal-head">
        <h2 id={titleId} className="ui-modal-title">{title}</h2>
        <button
          type="button"
          className="ui-modal-close"
          onClick={() => { setOpenState(false) }}
          disabled={busy}
          aria-label={closeLabel ?? t('modal.close')}
        >
          <Icon name="close" size={14} />
        </button>
      </header>
      {description != null ? <p className="ui-modal-desc">{description}</p> : null}
      <div ref={bodyRef} className="ui-modal-body" aria-busy={busy || undefined}>{children}</div>
      {hideConfirm ? null : (
        <div className="ui-modal-actions">
          <Button
            variant={confirmVariant}
            loading={confirmLoading}
            disabled={confirmDisabled}
            onClick={() => { onConfirm?.() }}
          >
            {confirmLabel ?? t('modal.confirm')}
          </Button>
        </div>
      )}
    </ModalShell>
  )
}
