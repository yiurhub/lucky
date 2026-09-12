// FormModal — the one save/create modal chrome. dsh Modal skeleton
// (header / body / footer with the dsh primitives' paddings) plus the
// shared save behaviours: phase status line under the title, busy
// confirm button (label swap + disabled — no spinner, no morph),
// inline error line, and the failure vignette from ModalShell.
//
// The caller owns the phase machine (`useSaveAction`) and the body;
// add/edit dual mode is just different labels, step flows ride
// onPrev/onNext/isLastStep. Dismissal is the header close button, not a
// footer button — a 取消 that only called onClose was a mislabelled close.

import type { ReactNode } from 'react';
import { Icon } from '@renderer/ui/components/icon';
import { Button, ModalShell } from '@renderer/ui/primitives';
import type { SavePhase } from '@renderer/ui/hooks/use-save-action';

interface FormModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'inspector';
  /** Live save phase driven by the caller's useSaveAction. */
  phase: SavePhase;
  /** Error message for the inline line (phase === 'error'). */
  error?: string | null;
  submit: () => void;
  /** Idle confirm label. Swap it for add/edit dual mode. */
  idleLabel?: ReactNode;
  savingLabel?: ReactNode;
  successLabel?: ReactNode;
  /** Confirm label while phase === 'error' (re-submit affordance). */
  errorLabel?: ReactNode;
  /** Verb stem inside the status line — "保存" → "保存中…" / "保存未成：…". */
  hint?: string;
  /** Idle status hint shown under the title. */
  idleHint?: ReactNode;
  /** Read-only surface — no confirm button (fields are the caller's job). */
  readOnly?: boolean;
  /** Enter must not submit (textareas / editors in the body). */
  noEnterSubmit?: boolean;
  /** Step flow: renders 上一步 / 下一步 until `isLastStep`. */
  onPrev?: () => void;
  onNext?: () => void;
  isLastStep?: boolean;
  children: ReactNode;
}

export function FormModal({
  open,
  onClose,
  title,
  size = 'md',
  phase,
  error,
  submit,
  idleLabel = '保存',
  savingLabel,
  successLabel = '已保存',
  errorLabel = '重试',
  hint = '保存',
  idleHint,
  readOnly = false,
  noEnterSubmit = false,
  onPrev,
  onNext,
  isLastStep = true,
  children,
}: FormModalProps): React.JSX.Element | null {
  const busy = phase === 'saving';
  const saving = savingLabel ?? `${hint}中…`;
  // String labels double as status-line copy so the header text and the
  // button always tell the same story (icon-node labels fall back).
  const success = typeof successLabel === 'string' ? successLabel : '已保存';

  // Enter advances a step flow instead of submitting mid-wizard.
  function confirm(): void {
    if (!isLastStep) {
      onNext?.();
      return;
    }
    submit();
  }

  return (
    <ModalShell
      open={open}
      size={size}
      onClose={onClose}
      onConfirm={readOnly ? undefined : confirm}
      noEnterSubmit={noEnterSubmit}
      error={phase === 'error'}
    >
      <header className="fm-head">
        <div className="fm-head-main">
          <h2 className="fm-title">{title}</h2>
          <span className={`fm-status is-${phase}`} key={phase}>
            {phase === 'saving'
              ? saving
              : phase === 'success'
                ? success
                : phase === 'error'
                  ? error
                    ? `${hint}未成：${error}`
                    : `${hint}未成，请重试`
                  : idleHint}
          </span>
        </div>
        <button type="button" className="fm-close" onClick={onClose} disabled={busy} aria-label="关闭">
          <Icon name="close" size={16} />
        </button>
      </header>

      <div className="fm-body">{children}</div>

      {phase === 'error' && error ? (
        <p className="fm-error" role="alert">
          {error}
        </p>
      ) : null}

      <footer className="fm-foot">
        {onPrev ? (
          <Button variant="secondary" onClick={onPrev} disabled={busy}>
            上一步
          </Button>
        ) : null}
        {!isLastStep && onNext ? (
          <Button variant="primary" onClick={onNext} disabled={busy}>
            下一步
          </Button>
        ) : readOnly ? null : (
          <Button variant="primary" onClick={submit} disabled={busy}>
            {phase === 'saving'
              ? saving
              : phase === 'success'
                ? successLabel
                : phase === 'error'
                  ? errorLabel
                  : idleLabel}
          </Button>
        )}
      </footer>
    </ModalShell>
  );
}
