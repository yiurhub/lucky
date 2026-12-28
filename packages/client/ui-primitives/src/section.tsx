// Editorial scaffolding inside a frosted-glass card: numbered
// Section + label-and-control Field.

import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react'

export interface SectionProps {
  /** 1-based index rendered as the section marker (01, 02, ...). */
  index: number
  title: ReactNode
  /** Trailing content inside the title row (e.g. "reset" link). */
  trailing?: ReactNode
  hint?: ReactNode
  className?: string
  children: ReactNode
}

/**
 * Numbered section. The marker is the only color moment on the card —
 * a 10px cyan numeral set in `font-variant-numeric: tabular-nums` so
 * two-digit numbers align.
 */
export function Section({ index, title, trailing, hint, className, children }: SectionProps): React.JSX.Element {
  return (
    <section className={className ? `ui-section ${className}` : 'ui-section'}>
      <header className="ui-section-head">
        <span className="ui-section-marker">{String(index).padStart(2, '0')}</span>
        <h3 className="ui-section-title">{title}</h3>
        {trailing ? <div className="ui-section-trailing">{trailing}</div> : null}
      </header>
      <div className="ui-section-body">{children}</div>
      {hint ? <p className="ui-section-hint">{hint}</p> : null}
    </section>
  )
}

export interface FieldProps {
  label: ReactNode
  /** Control id. When set, the label is a real `<label htmlFor>` and a single
   *  child control receives the id, aria-describedby and invalid/required wiring. */
  htmlFor?: string
  hint?: ReactNode
  /** Validation message; replaces the hint visually and wires aria-invalid. */
  error?: ReactNode
  required?: boolean
  disabled?: boolean
  className?: string
  children: ReactNode
}

/**
 * Form row. With `htmlFor` the label renders as a real <label> and the
 * child control is wired for id/aria-describedby/aria-invalid/aria-required.
 * Without it the label renders as a plain span for composite controls.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  disabled = false,
  className,
  children,
}: FieldProps): React.JSX.Element {
  const autoId = useId()
  const controlId = htmlFor ?? autoId
  const hintId = `${controlId}-hint`
  const errorId = `${controlId}-error`
  const describedBy = error ? errorId : hint ? hintId : undefined
  let control: ReactNode = children
  if (htmlFor && isValidElement(children)) {
    const child = children as ReactElement<Record<string, unknown>>
    const childDescribedBy = typeof child.props['aria-describedby'] === 'string'
      ? child.props['aria-describedby']
      : undefined
    const mergedDescribedBy = [childDescribedBy, describedBy].filter(Boolean).join(' ') || undefined
    control = cloneElement(child, {
      id: child.props.id ?? htmlFor,
      'aria-describedby': mergedDescribedBy,
      ...(error ? { 'aria-invalid': true } : {}),
      ...(required ? { 'aria-required': true } : {}),
    })
  }
  return (
    <div
      className={[
        'ui-field',
        error ? 'is-invalid' : '',
        disabled ? 'is-disabled' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
    >
      {htmlFor ? (
        <label className="ui-field-label" htmlFor={htmlFor}>
          {label}
          {required ? <span className="ui-field-required" aria-hidden="true"> *</span> : null}
        </label>
      ) : (
        <span className="ui-field-label">
          {label}
          {required ? <span className="ui-field-required" aria-hidden="true"> *</span> : null}
        </span>
      )}
      <div className="ui-field-control">{control}</div>
      {error ? (
        <p id={errorId} className="ui-field-error" role="alert">{error}</p>
      ) : hint ? (
        <p id={hintId} className="ui-field-hint">{hint}</p>
      ) : null}
    </div>
  )
}
