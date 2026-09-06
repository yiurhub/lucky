// SaveFx wraps <Modal> with the phase-driven chrome (status line,
// button morph, error vignette, success burst+sparkles) shared
// across every save modal. The host carries both `psn-modal-host`
// and `cron-modal-host` so existing CSS rule sets keyed off either
// name continue to fire.

import type { ReactNode } from 'react';
import { Modal } from '@renderer/ui/primitives';
import { Icon } from './icon';
import type { SavePhase } from '@renderer/ui/hooks/use-save-action';

interface SaveFxProps {
  open: boolean;
  /** Modal title content. SaveFx appends the status line right under
   *  whatever the caller renders here, so the title can stay focused
   *  on the surface-specific copy. */
  title: ReactNode;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'inspector';
  noEnterSubmit?: boolean;
  confirmVariant?: 'primary' | 'danger';
  onClose: () => void;

  /** Phase machine driven by the caller's `useSaveAction`. */
  phase: SavePhase;
  error: string | null;
  /** Trigger the save action returned by the phase hook. */
  submit: () => void;
  /** Idle button label (rendered when phase !== saving|success|error). */
  idleLabel: string;
  /** Verb stem inside the status line — e.g. "保存" → "保存中" / "保存未成". */
  hint: string;
  /** Optional under-title hint shown when phase === 'idle'. */
  idleHint?: string;
  /** Per-phase button-label overrides. */
  savingLabel?: ReactNode;
  successLabel?: ReactNode;
  errorLabel?: ReactNode;
  /** When `false`, SaveFx skips its default burst+sparkles render —
   *  callers anchor the particles themselves at a specific element. */
  renderSuccessFx?: boolean;
}

// Six sparkle trajectories consumed by the shared psn-sparkle keyframe.
const SPARKLES: readonly { tx: number; ty: number; d: string }[] = [
  { tx: 52, ty: -20, d: '0s' },
  { tx: 26, ty: -46, d: '0.06s' },
  { tx: -26, ty: -46, d: '0.12s' },
  { tx: -52, ty: -20, d: '0.18s' },
  { tx: -40, ty: 24, d: '0.24s' },
  { tx: 40, ty: 24, d: '0.30s' },
];

/** Burst + sparkles cluster — exported so consumers can mount it at
 *  any anchor they like. The cluster is empty until `phase === 'success'`,
 *  so it's safe to render unconditionally inside the modal body. */
export function SaveFxSuccessFx(): React.JSX.Element {
  return (
    <>
      <span className="psn-burst-ring" aria-hidden />
      <span className="psn-sparkles" aria-hidden>
        {SPARKLES.map((s, i) => (
          <i
            key={i}
            style={{ ['--tx' as string]: `${s.tx}px`, ['--ty' as string]: `${s.ty}px`, ['--d' as string]: s.d }}
          />
        ))}
      </span>
    </>
  );
}

export function SaveFx({
  open,
  title,
  children,
  size = 'md',
  noEnterSubmit = false,
  confirmVariant = 'primary',
  onClose,
  phase,
  error,
  submit,
  idleLabel,
  hint,
  idleHint,
  savingLabel,
  successLabel,
  errorLabel,
  renderSuccessFx = true,
}: SaveFxProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <div className="psn-modal-host cron-modal-host" data-phase={phase}>
      {phase === 'error' && <div className="psn-vignette" aria-hidden />}
      <Modal
        open
        size={size}
        noEnterSubmit={noEnterSubmit}
        confirmVariant={confirmVariant}
        onConfirm={submit}
        onClose={onClose}
        title={
          <>
            {title}
            <span className="psn-status-line" key={phase}>
              {/* ✶ glyph — replaces the legacy three-dot spinner. */}
              {phase === 'saving' && (
                <>
                  {hint}中<span className="psn-status-dots" aria-hidden />
                </>
              )}
              {phase === 'success' && '已归档'}
              {phase === 'error' && (error ? `${hint}未成：${error}` : `${hint}未成，请重试`)}
              {phase === 'idle' && idleHint && <span className="psn-status-line--hint">{idleHint}</span>}
            </span>
          </>
        }
        confirmLabel={
          phase === 'saving' ? (
            <span className="psn-confirm-content">
              <span className="psn-confirm-dots" aria-hidden />
              {savingLabel ?? `${idleLabel}中`}
            </span>
          ) : phase === 'success' ? (
            <span className="psn-confirm-content">
              {successLabel ?? (
                <>
                  <Icon name="check" size={14} /> 已归档
                </>
              )}
            </span>
          ) : phase === 'error' ? (
            <span className="psn-confirm-content">
              {errorLabel ?? (
                <>
                  <Icon name="alert-triangle" size={14} /> 再试一次
                </>
              )}
            </span>
          ) : (
            idleLabel
          )
        }
      >
        <div className="save-fx-body">{children}</div>
        {phase === 'success' && renderSuccessFx && (
          <div className="save-fx-success-anchor">
            <SaveFxSuccessFx />
          </div>
        )}
      </Modal>
    </div>
  );
}
