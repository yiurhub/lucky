// FormModal — public component (modeled on SaveFx's interaction).
//
// Generic settings-form modal: title + stepper nav + active pane +
// save footer. The save action goes through a `useSaveAction` hook so
// the caller owns the network/IO; we own the lock overlay + idle /
// saving / success / error states and the open/close animation.
//
// Children render into the active pane slot only — FormModal decides
// which step's content is in the DOM via the `step` prop. Use the
// `<Field>` sub-component for inputs so they pick up the global
// disabled-while-saving state.
//
// Animations: animejs v4 (already a dep). Open/close fade+scale,
// step crossfade, save lock overlay fade+blur, SaveFx-style
// burst + sparkles on success, red vignette on error.

import { useEffect, useRef } from 'react';
import { animate, stagger } from 'animejs';
import { Icon, type IconName } from '@renderer/ui/components/icon';
import { Button, ModalShell } from '@renderer/ui/primitives';

// Six sparkle trajectories consumed by the shared psn-sparkle keyframe.
// Same as SaveFx so the success animation reads as one design language
// across every settings modal.
const SPARKLES: readonly { tx: number; ty: number; d: string }[] = [
  { tx: 52, ty: -20, d: '0s' },
  { tx: 26, ty: -46, d: '0.06s' },
  { tx: -26, ty: -46, d: '0.12s' },
  { tx: -52, ty: -20, d: '0.18s' },
  { tx: -40, ty: 24, d: '0.24s' },
  { tx: 40, ty: 24, d: '0.30s' },
];

export type SavePhase = 'idle' | 'saving' | 'success' | 'error';

export interface FormModalStep {
  id: string;
  label: string;
  icon: IconName;
  hint?: string;
}

interface FormModalProps {
  open: boolean;
  /** "lg" | "md" — controls max-width. */
  size?: 'lg' | 'md';
  onClose: () => void;
  /** Live save phase driven by the caller's useSaveAction. */
  phase: SavePhase;
  error: string | null;
  submit: () => void;
  /** Title in the modal header. */
  title: React.ReactNode;
  /** Stepper rail. Set `false` to hide the built-in stepper so the
   *  caller can render their own inside the body. */
  steps?: readonly FormModalStep[] | false;
  /** Active step id. Controlled by the caller. */
  step?: string;
  onStepChange?: (id: string) => void;
  onPrev?: () => void;
  /** Called when the "下一步" button is clicked. Only needed when
   *  `steps={false}` and the caller manages its own step state. */
  onNext?: () => void;
  /** Whether the active step is the last one. Save / Cancel are only
   *  shown on the last step. On earlier steps only Back is shown. */
  isLastStep?: boolean;
  onCancel?: () => void;
  /** Right-side footer slot — typically a submit label. */
  idleLabel?: React.ReactNode;
  savingLabel?: React.ReactNode;
  successLabel?: React.ReactNode;
  errorLabel?: React.ReactNode;
  /** Hint copy shown under the save button. Pass empty string to hide. */
  idleHint?: string;
  /** Verb stem inside the status line. e.g. "保存" → "保存中" / "保存未成". */
  hint?: string;
  /** When true, all footer buttons (Back / Cancel / Save) are
   *  right-aligned in a single row. Default `false` puts Back / Cancel
   *  on the left and Save on the right. */
  rightAlignFooter?: boolean;
  /** Body content. Rendered as the active step's pane. */
  children: React.ReactNode;
  /** Extra content rendered above the footer (e.g. error banner). */
  footerExtras?: React.ReactNode;
}

export function FormModal({
  open,
  size = 'lg',
  onClose,
  phase,
  error,
  submit,
  title,
  steps,
  step,
  onStepChange,
  onPrev,
  onNext,
  isLastStep = true,
  onCancel,
  idleLabel = '保存',
  savingLabel = '保存中',
  successLabel = (
    <>
      <Icon name="check" size={14} /> 已保存
    </>
  ),
  errorLabel = (
    <>
      <Icon name="alert-triangle" size={14} /> 再试一次
    </>
  ),
  idleHint = '点击右下「保存」以提交编辑',
  hint = '保存',
  rightAlignFooter = false,
  children,
  footerExtras,
}: FormModalProps): React.JSX.Element | null {
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // Re-run the stagger when the active step changes.
  useEffect(() => {
    if (!open) return;
    if (!bodyRef.current) return;
    const targets = bodyRef.current.querySelectorAll<HTMLElement>('[data-stagger]');
    if (targets.length === 0) return;
    animate(targets, {
      opacity: [0, 1],
      translateY: [10, 0],
      duration: 320,
      delay: stagger(36),
      ease: 'out(2)',
    });
  }, [step, open]);

  // Success burst visuals are CSS-driven (data-phase=success sets
  // opacity/pointer on the always-mounted .fm-confirm-fx element).

  const currentStepIdx = steps && step ? steps.findIndex((s) => s.id === step) : -1;

  return (
    <ModalShell
      open={open}
      size={size}
      onClose={onClose}
      closeOnBackdrop={false}
      shellClassName={`fm-shell fm-shell--${size}`}
      backdropClassName="fm-backdrop"
      backdropDataPhase={phase}
    >
      {phase === 'error' ? <div className="fm-vignette" aria-hidden /> : null}
      <header className="fm-head">
        <div className="fm-head-title">
          {title}
          <span className="fm-status-line" key={phase}>
            {phase === 'saving' ? (
              <>
                {hint}中
                <i className="fm-status-dots" aria-hidden>
                  <i />
                  <i />
                  <i />
                </i>
              </>
            ) : phase === 'success' ? (
              `${hint}成功`
            ) : phase === 'error' ? (
              error ? (
                `${hint}未成：${error}`
              ) : (
                `${hint}未成，请重试`
              )
            ) : null}
          </span>
        </div>
        <button
          type="button"
          className="fm-head-close"
          onClick={onClose}
          disabled={phase === 'saving'}
          aria-label="关闭"
        >
          <Icon name="close" size={16} />
        </button>
      </header>

      {steps && steps.length > 0 ? (
        <nav className="fm-rail" aria-label="form steps">
          {steps.map((s, i) => {
            const isActive = s.id === step;
            const isPast = currentStepIdx >= 0 && i < currentStepIdx;
            return (
              <button
                key={s.id}
                type="button"
                className={`fm-step${isActive ? ' is-active' : ''}${isPast ? ' is-past' : ''}`}
                onClick={() => onStepChange?.(s.id)}
                disabled={phase === 'saving'}
                aria-current={isActive ? 'step' : undefined}
                data-stagger
              >
                <span className="fm-step-num">0{i + 1}</span>
                <span className="fm-step-icon">
                  <Icon name={s.icon} size={14} />
                </span>
                <span className="fm-step-label">{s.label}</span>
                {s.hint ? <span className="fm-step-hint">{s.hint}</span> : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      <div className="fm-body" ref={bodyRef}>
        <div className="fm-body-inner">{children}</div>
      </div>

      {footerExtras}

      <footer className="fm-foot">
        {rightAlignFooter ? (
          // All actions right-aligned. Order: Back → Cancel → Save
          // (or Next on non-final steps). Hint hidden.
          <div className="fm-foot-right">
            {onPrev ? (
              <Button variant="secondary" onClick={onPrev} disabled={phase === 'saving'} data-stagger>
                <Icon name="arrow-left" size={13} />
                <span>上一步</span>
              </Button>
            ) : null}
            {isLastStep && onCancel ? (
              <Button variant="secondary" onClick={onCancel} disabled={phase === 'saving'} data-stagger>
                <span>取消</span>
              </Button>
            ) : null}
            {isLastStep ? (
              <button
                type="button"
                className={`fm-save fm-save--${phase}`}
                onClick={submit}
                disabled={phase === 'saving'}
                data-stagger
              >
                {phase === 'saving' ? (
                  <span className="fm-confirm-content">
                    <i className="fm-confirm-dots" aria-hidden>
                      <i />
                      <i />
                      <i />
                    </i>
                    {savingLabel}
                  </span>
                ) : phase === 'success' ? (
                  <span className="fm-confirm-content">{successLabel}</span>
                ) : phase === 'error' ? (
                  <span className="fm-confirm-content">{errorLabel}</span>
                ) : (
                  idleLabel
                )}
                {phase === 'success' ? (
                  <span className="fm-confirm-fx" aria-hidden>
                    <span className="fm-burst-ring" />
                    <span className="fm-sparkles">
                      {SPARKLES.map((s, i) => (
                        <i
                          key={i}
                          style={{
                            ['--tx' as string]: `${s.tx}px`,
                            ['--ty' as string]: `${s.ty}px`,
                            ['--d' as string]: s.d,
                          }}
                        />
                      ))}
                    </span>
                  </span>
                ) : null}
              </button>
            ) : onNext || (steps && onStepChange && currentStepIdx < steps.length - 1) ? (
              <Button
                variant="primary"
                onClick={() => {
                  if (onNext) {
                    onNext();
                    return;
                  }
                  if (steps && onStepChange) onStepChange(steps[currentStepIdx + 1].id);
                }}
                disabled={phase === 'saving'}
                data-stagger
              >
                <span>下一步</span>
                <Icon name="arrow-right" size={13} />
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {/* Left side: Back / Cancel pair. On non-final steps only
                  Back is shown. On the last step both are visible
                  (Cancel discards, Back returns to the previous step). */}
            <div className="fm-foot-left">
              {onPrev ? (
                <Button variant="secondary" onClick={onPrev} disabled={phase === 'saving'} data-stagger>
                  <Icon name="arrow-left" size={13} />
                  <span>上一步</span>
                </Button>
              ) : null}
              {isLastStep && onCancel ? (
                <Button variant="secondary" onClick={onCancel} disabled={phase === 'saving'} data-stagger>
                  <Icon name="close" size={13} />
                  <span>取消</span>
                </Button>
              ) : null}
            </div>

            {idleHint ? <div className="fm-foot-hint">{idleHint}</div> : <div />}

            {/* Right side: save. Hidden on non-final steps so the
                  modal feels like a guided flow, not a submit form. */}
            {isLastStep ? (
              <button
                type="button"
                className={`fm-save fm-save--${phase}`}
                onClick={submit}
                disabled={phase === 'saving'}
                data-stagger
              >
                {phase === 'saving' ? (
                  <span className="fm-confirm-content">
                    <i className="fm-confirm-dots" aria-hidden>
                      <i />
                      <i />
                      <i />
                    </i>
                    {savingLabel}
                  </span>
                ) : phase === 'success' ? (
                  <span className="fm-confirm-content">{successLabel}</span>
                ) : phase === 'error' ? (
                  <span className="fm-confirm-content">{errorLabel}</span>
                ) : (
                  idleLabel
                )}
                {phase === 'success' ? (
                  <span className="fm-confirm-fx" aria-hidden>
                    <span className="fm-burst-ring" />
                    <span className="fm-sparkles">
                      {SPARKLES.map((s, i) => (
                        <i
                          key={i}
                          style={{
                            ['--tx' as string]: `${s.tx}px`,
                            ['--ty' as string]: `${s.ty}px`,
                            ['--d' as string]: s.d,
                          }}
                        />
                      ))}
                    </span>
                  </span>
                ) : null}
              </button>
            ) : onNext || (steps && onStepChange && currentStepIdx < steps.length - 1) ? (
              <Button
                variant="primary"
                onClick={() => {
                  if (onNext) {
                    onNext();
                    return;
                  }
                  if (steps && onStepChange) onStepChange(steps[currentStepIdx + 1].id);
                }}
                disabled={phase === 'saving'}
                data-stagger
              >
                <span>下一步</span>
                <Icon name="arrow-right" size={13} />
              </Button>
            ) : null}
          </>
        )}
      </footer>
    </ModalShell>
  );
}
