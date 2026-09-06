// OS window controls (minimize / maximize-restore / close) bound to the
// `window.lucky.window.windowControls` preload bridge. Renders nothing when
// the bridge is unavailable (e.g. native-framed windows). Visuals live in
// the `.app-window-controls` rules in style.css — dsh token driven.

import React, { useEffect, useState } from 'react';
import { Minus, CloseSmall } from '@icon-park/react';

interface WinControls {
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  unmaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  close(): Promise<void>;
  maximizedChanged: {
    on(cb: (payload: { is_maximized: boolean }) => void): () => void;
  };
}

const getWindowControls = (): WinControls | null =>
  ((window.lucky as unknown as { window?: { windowControls?: WinControls } }).window ?? undefined)?.windowControls ??
  null;

const WindowMaximizeIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="3.5" y="3.5" width="11" height="11" rx="1.2" />
  </svg>
);

const WindowRestoreIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="4.75" y="6.75" width="8" height="8" rx="1.1" />
    <path
      d="M6.5 5.25V4.5c0-.7.57-1.25 1.25-1.25h5c.69 0 1.25.56 1.25 1.25v5c0 .69-.56 1.25-1.25 1.25h-.7"
      strokeWidth="1.2"
    />
  </svg>
);

export const WindowControls: React.FC = () => {
  const controls = getWindowControls();
  const [isMaximized, setIsMaximized] = useState(false);
  const [available, setAvailable] = useState(Boolean(controls));

  useEffect(() => {
    const c = getWindowControls();
    if (!c) {
      setAvailable(false);
      return;
    }
    let mounted = true;
    void c
      .isMaximized()
      .then((state) => {
        if (mounted) setIsMaximized(state);
      })
      .catch(() => {
        if (mounted) setAvailable(false);
      });
    const off = c.maximizedChanged.on(({ is_maximized }) => {
      if (mounted) setIsMaximized(is_maximized);
    });
    return () => {
      mounted = false;
      off();
    };
  }, []);

  if (!available || !controls) return null;

  return (
    <div className="app-window-controls" data-no-drag>
      <button
        type="button"
        className="app-window-controls__button"
        onClick={() => void controls.minimize()}
        aria-label="Minimize"
      >
        <Minus theme="outline" size="14" fill="currentColor" strokeWidth={4} />
      </button>
      <button
        type="button"
        className="app-window-controls__button"
        onClick={() => void (isMaximized ? controls.unmaximize() : controls.maximize())}
        aria-label={isMaximized ? 'Restore' : 'Maximize'}
      >
        {isMaximized ? <WindowRestoreIcon size={14} /> : <WindowMaximizeIcon size={14} />}
      </button>
      <button
        type="button"
        className="app-window-controls__button app-window-controls__button--close"
        onClick={() => void controls.close()}
        aria-label="Close"
      >
        <CloseSmall theme="outline" size="16" fill="currentColor" strokeWidth={3} />
      </button>
    </div>
  );
};
