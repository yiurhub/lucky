// Editorial scaffolding inside a frosted-glass card: numbered
// Section + label-and-control Field.

import type { ReactNode } from 'react';

interface SectionProps {
  /** 1-based index rendered as the section marker (01, 02, ...). */
  index: number;
  title: ReactNode;
  /** Trailing content inside the title row (e.g. "reset" link). */
  trailing?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}

/**
 * Numbered section. The marker is the only color moment on the card —
 * a 10px cyan numeral set in `font-variant-numeric: tabular-nums` so
 * two-digit numbers align.
 */
export function Section({ index, title, trailing, hint, children }: SectionProps): React.JSX.Element {
  return (
    <section className="ui-section">
      <header className="ui-section-head">
        <span className="ui-section-marker">{String(index).padStart(2, '0')}</span>
        <h3 className="ui-section-title">{title}</h3>
        {trailing ? <div className="ui-section-trailing">{trailing}</div> : null}
      </header>
      <div className="ui-section-body">{children}</div>
      {hint ? <p className="ui-section-hint">{hint}</p> : null}
    </section>
  );
}

interface FieldProps {
  label: ReactNode;
  /** Short key used to associate the <label> with its control. */
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}

/**
 * Form row. If `htmlFor` is omitted the label renders as a plain
 * span (use when the control is composite, e.g. a slider + value
 * display).
 */
export function Field({ label, htmlFor, hint, children }: FieldProps): React.JSX.Element {
  return (
    <div className="ui-field">
      {htmlFor ? (
        <label className="ui-field-label" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="ui-field-label">{label}</span>
      )}
      <div className="ui-field-control">{children}</div>
      {hint ? <p className="ui-field-hint">{hint}</p> : null}
    </div>
  );
}
