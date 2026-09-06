// FormField — labeled input wrapper. Used inside FormModal's body
// so the lock-overlay + global disabled state can reach every control.

import { Icon } from '@renderer/ui/components/icon';
import type { ReactNode } from 'react';

interface FieldProps {
  label: string;
  hint?: string;
  required?: boolean;
  valid?: boolean;
  invalid?: boolean;
  counter?: string;
  counterTone?: 'ok' | 'over';
  disabled?: boolean;
  children: ReactNode;
}

export function Field({
  label,
  hint,
  required,
  valid,
  invalid,
  counter,
  counterTone,
  disabled,
  children,
}: FieldProps): React.JSX.Element {
  return (
    <div
      className={`fm-field${invalid ? ' is-invalid' : ''}${valid ? ' is-valid' : ''}${disabled ? ' is-disabled' : ''}`}
    >
      <div className="fm-field-head">
        <span className="fm-field-label">
          {required ? (
            <span className="fm-field-required" aria-hidden>
              ◆
            </span>
          ) : null}
          {label}
        </span>
        <span className="fm-field-tail">
          {counter ? <span className={`fm-field-counter is-${counterTone ?? 'ok'}`}>{counter}</span> : null}
          {valid ? (
            <span className="fm-field-mark" aria-hidden>
              <Icon name="check" size={11} />
            </span>
          ) : null}
        </span>
      </div>
      <div className="fm-field-control">{children}</div>
      {hint ? <p className="fm-field-hint">{hint}</p> : null}
    </div>
  );
}
