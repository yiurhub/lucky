// FormModal — the one save/create modal chrome. dsh Modal skeleton
// (header / body / footer with the dsh primitives' paddings) plus the
// shared save behaviours: phase status line under the title, busy
// confirm button (label swap + disabled — no spinner, no morph),
// inline error line, and the failure vignette from ModalShell.
//
// The caller owns the phase machine (`useSaveAction`) and the body;
// add/edit dual mode is just different labels, step flows ride
// onPrev/onNext/isLastStep. Open state supports controlled (`open`) and
// uncontrolled (`defaultOpen`) usage; while saving, close requests (header
// button, Escape, backdrop) and Enter are ignored.

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from '@lucky/ui-primitives'
import { Button, ModalShell, useControllableState } from '@lucky/ui-primitives'
import type { SavePhase } from '@lucky/client-runtime/hooks/use-save-action.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from '@lucky/ui-components/locales.js'

export interface FormModalProps {
  /** Controlled open state. Omit for uncontrolled usage with `defaultOpen`. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'inspector'
  /** Live save phase driven by the caller's useSaveAction. */
  phase: SavePhase
  /** Error message for the inline line (phase === 'error'). */
  error?: string | null
  /** Confirm / Enter action. */
  onConfirm: () => void
  /** Disable the primary action until the form is valid (still editable). */
  confirmDisabled?: boolean
  /** Idle confirm label. Swap it for add/edit dual mode. */
  idleLabel?: ReactNode
  savingLabel?: ReactNode
  successLabel?: ReactNode
  /** Confirm label while phase === 'error' (re-submit affordance). */
  errorLabel?: ReactNode
  /** Verb stem inside the status line — "保存" → "保存中" / "保存未成：…". */
  hint?: string
  /** Idle status hint shown under the title. */
  idleHint?: ReactNode
  /** Read-only surface — no confirm button (fields are the caller's job). */
  readOnly?: boolean
  /** Enter must not submit (textareas / editors in the body). */
  noEnterSubmit?: boolean
  /** Lock the whole body while saving. Split-panel modals pass false and
   *  inert only their editable column, keeping the preview live. */
  lockBody?: boolean
  /** Step flow: renders 上一步 / 下一步 until `isLastStep`. */
  onPrev?: () => void
  onNext?: () => void
  isLastStep?: boolean
  /** Extra class on the dialog element. */
  className?: string
  /** Accessible label of the header close button. */
  closeLabel?: string
  children: ReactNode
}

export function FormModal({
  open,
  defaultOpen = false,
  onOpenChange,
  title,
  description,
  size = 'md',
  phase,
  error,
  onConfirm,
  confirmDisabled = false,
  idleLabel,
  savingLabel,
  successLabel,
  errorLabel,
  hint,
  idleHint,
  readOnly = false,
  noEnterSubmit = false,
  lockBody = true,
  onPrev,
  onNext,
  isLastStep = true,
  className,
  closeLabel,
  children,
}: FormModalProps): React.JSX.Element | null {
  const t = useT(NS)
  const hintText = hint ?? t('formModal.save')
  const titleId = useId()
  const [openState, setOpenState] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const busy = phase === 'saving'
  const bodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.inert = busy && lockBody
  }, [busy, lockBody])
  const saving = savingLabel ?? t('formModal.saving', { hint: hintText })
  // String labels double as status-line copy so the header text and the
  // button always tell the same story (icon-node labels fall back).
  const success = typeof successLabel === 'string' ? successLabel : t('formModal.saved')
  const idle = idleLabel ?? t('formModal.save')
  const failure = errorLabel ?? t('formModal.retry')

  function handleOpenChange(next: boolean): void {
    if (!next && busy) return
    setOpenState(next)
  }

  function requestClose(): void {
    handleOpenChange(false)
  }

  // Enter advances a step flow instead of submitting mid-wizard.
  function confirm(): void {
    if (busy || confirmDisabled) return
    if (!isLastStep) {
      onNext?.()
      return
    }
    onConfirm()
  }

  return (
    <ModalShell
      open={openState}
      onOpenChange={handleOpenChange}
      size={size}
      onConfirm={readOnly || busy ? undefined : confirm}
      noEnterSubmit={noEnterSubmit}
      labelledBy={titleId}
      error={phase === 'error'}
      backdropDataPhase={phase}
      {...(className === undefined ? {} : { shellClassName: className })}
    >
      <header className="fm-head">
        <div className="fm-head-main">
          <h2 id={titleId} className="fm-title">{title}</h2>
          <span
            className={`fm-status is-${phase}`}
            key={phase}
            role={phase === 'error' ? 'alert' : undefined}
          >
            {phase === 'saving'
              ? <span className="ui-loading-inline"><span className="ui-loading-glyph" aria-hidden="true">✶</span>{saving}</span>
              : phase === 'success'
                ? success
                : phase === 'error'
                  ? error
                    ? t('formModal.failed', { hint: hintText, error: localizedError(error) })
                    : t('formModal.failedRetry', { hint: hintText })
                  : idleHint}
          </span>
        </div>
        <button
          type="button"
          className="ui-modal-close"
          onClick={requestClose}
          disabled={busy}
          aria-label={closeLabel ?? t('formModal.close')}
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      {description != null ? <p className="fm-description">{description}</p> : null}

      <div ref={bodyRef} className="fm-body" aria-busy={busy || undefined}>{children}</div>

      <footer className="fm-foot">
        {onPrev ? (
          <Button variant="outline" onClick={onPrev} disabled={busy}>
            {t('formModal.prev')}
          </Button>
        ) : null}
        {!isLastStep && onNext ? (
          <Button variant="primary" onClick={onNext} disabled={busy}>
            {t('formModal.next')}
          </Button>
        ) : readOnly ? null : (
          <Button variant="primary" onClick={onConfirm} disabled={busy || confirmDisabled} loading={busy}>
            {phase === 'saving'
              ? saving
              : phase === 'success'
                ? <span className="fm-confirm-content"><Icon name="check" size={14} /> {success}</span>
                : phase === 'error'
                  ? <span className="fm-confirm-content"><Icon name="alert-triangle" size={14} /> {failure}</span>
                  : idle}
          </Button>
        )}
      </footer>
    </ModalShell>
  )
}
