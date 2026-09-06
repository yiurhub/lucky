// Unified frameless-window titlebar for every Lucky OS window.
//
// variant='dialog' (default) — ask/approval popups via WindowShell: JS
// drag (useDragWindow — `-webkit-app-region: drag` breaks under the
// modal-panel z-order) + a single close button.
// variant='standard' — console window: native CSS drag region (keeps
// Windows snap behaviour on the resizable shell) + full
// minimize/maximize/close controls via the preload bridge.

import type { ReactNode } from 'react';
import { Icon } from '@renderer/ui/components/icon';
import { useDragWindow } from './use-drag-window';
import { WindowControls } from './window-controls';

interface Props {
  /** 'standard' = min/max/close window controls (frameless main shells);
   *  'dialog' = single close button (ask/approval popups). */
  variant?: 'standard' | 'dialog';
  /** Display title. If absent, the titlebar collapses to a small dot
   *  accent (useful for flyouts that don't need a label). */
  title?: ReactNode;
  /** Optional leading icon (e.g. the Lucky brand icon). When absent the small
   *  dot accent is shown. */
  icon?: ReactNode;
  /** Optional slot to the right of the title but left of the close
   *  button (e.g. status, count). */
  aside?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
}

/**
 * The `useDragWindow` ref is spread on the outer element only for the
 * dialog variant (JS drag); the close button is marked `data-no-drag`
 * so the drag-start selector in the hook skips it. The standard variant
 * drags via `-webkit-app-region` CSS and the controls container carries
 * `data-no-drag` for symmetry.
 */
export function Titlebar({
  variant = 'dialog',
  title,
  icon,
  aside,
  onClose,
  closeLabel = '关闭',
}: Props): React.JSX.Element {
  const isDialog = variant === 'dialog';
  const dragRef = useDragWindow<HTMLDivElement>(isDialog);
  return (
    <div
      ref={isDialog ? dragRef : undefined}
      className={`ui-titlebar${isDialog ? '' : ' ui-titlebar--standard'}`}
      data-drag-handle
    >
      {icon ? (
        <span className="ui-titlebar-icon">{icon}</span>
      ) : (
        <span className="ui-titlebar-dot" aria-hidden="true" />
      )}
      {title ? <div className="ui-titlebar-title">{title}</div> : null}
      {aside ? <div className="ui-titlebar-aside">{aside}</div> : null}
      {isDialog ? (
        onClose ? (
          <button
            type="button"
            className="ui-titlebar-close"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onClose}
            data-no-drag
          >
            <Icon name="close" size={12} />
          </button>
        ) : null
      ) : (
        <WindowControls />
      )}
    </div>
  );
}
