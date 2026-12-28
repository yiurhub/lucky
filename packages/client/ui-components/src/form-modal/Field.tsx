// Field — labeled input wrapper. Used inside FormModal's body so the
// required/valid/invalid chrome and aria wiring can reach the control.

import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react'
import { Icon } from '@lucky/ui-primitives'

export interface FieldProps {
  label: string
  hint?: string
  /** Validation message rendered as an alert in place of the hint. */
  error?: string | null
  required?: boolean
  valid?: boolean
  invalid?: boolean
  counter?: string
  counterTone?: 'ok' | 'over'
  disabled?: boolean
  /** Control id; when set, renders a real <label htmlFor> and wires a single child control. */
  htmlFor?: string
  className?: string
  children: ReactNode
}

export function Field({
  label,
  hint,
  error,
  required,
  valid,
  invalid,
  counter,
  counterTone,
  disabled,
  htmlFor,
  className,
  children,
}: FieldProps): React.JSX.Element {
  const autoId = useId()
  const controlId = htmlFor ?? autoId
  const hintId = `${controlId}-hint`
  const errorId = `${controlId}-error`
  const isInvalid = invalid === true || (typeof error === 'string' && error !== '')
  const describedBy = error ? errorId : hint ? hintId : undefined
  let control: ReactNode = children
  if (htmlFor && isValidElement(children)) {
    const child = children as ReactElement<Record<string, unknown>>
    const existing = typeof child.props['aria-describedby'] === 'string' ? child.props['aria-describedby'] : undefined
    control = cloneElement(child, {
      id: child.props.id ?? htmlFor,
      'aria-describedby': [existing, describedBy].filter(Boolean).join(' ') || undefined,
      ...(isInvalid ? { 'aria-invalid': true } : {}),
      ...(required ? { 'aria-required': true } : {}),
    })
  }
  return (
    <div
      className={[
        'fm-field',
        isInvalid ? ' is-invalid' : '',
        valid ? ' is-valid' : '',
        disabled ? ' is-disabled' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
    >
      <div className="fm-field-head">
        {htmlFor ? (
          <label className="fm-field-label" htmlFor={htmlFor}>
            {required ? (
              <span className="fm-field-required" aria-hidden="true">◆</span>
            ) : null}
            {label}
          </label>
        ) : (
          <span className="fm-field-label">
            {required ? (
              <span className="fm-field-required" aria-hidden="true">◆</span>
            ) : null}
            {label}
          </span>
        )}
        <span className="fm-field-tail">
          {counter ? <span className={`fm-field-counter is-${counterTone ?? 'ok'}`}>{counter}</span> : null}
          {valid ? (
            <span className="fm-field-mark" aria-hidden="true">
              <Icon name="check" size={11} />
            </span>
          ) : null}
        </span>
      </div>
      <div className="fm-field-control">{control}</div>
      {error ? (
        <p id={errorId} className="fm-field-error" role="alert">{error}</p>
      ) : hint ? (
        <p id={hintId} className="fm-field-hint">{hint}</p>
      ) : null}
    </div>
  )
}
