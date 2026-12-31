// OS window controls (minimize / maximize-restore / close) bound to the
// the shell's window-controls bridge. Renders nothing when
// the bridge is unavailable (e.g. native-framed windows). Visuals live in
// the `.app-window-controls` rules in style.css — dsh token driven.

import React, { useEffect, useState } from 'react'
import { shell } from '@lucky/client-runtime/host.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

interface WinControls {
  minimize(): Promise<void>
  maximize(): Promise<void>
  unmaximize(): Promise<void>
  isMaximized(): Promise<boolean>
  close(): Promise<void>
  maximizedChanged: {
    on(cb: (payload: { is_maximized: boolean }) => void): () => void
  }
}

const getWindowControls = (): WinControls | null =>
  (shell?.window as { windowControls?: WinControls } | undefined)?.windowControls ??
  null

const WindowMinimizeIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M4.5 9h9" strokeLinecap="round" />
  </svg>
)

const WindowMaximizeIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="3.5" y="3.5" width="11" height="11" rx="1.2" />
  </svg>
)

const WindowCloseIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <path d="M5 5l8 8" strokeLinecap="round" />
    <path d="M13 5l-8 8" strokeLinecap="round" />
  </svg>
)

const WindowRestoreIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4">
    <rect x="4.75" y="6.75" width="8" height="8" rx="1.1" />
    <path
      d="M6.5 5.25V4.5c0-.7.57-1.25 1.25-1.25h5c.69 0 1.25.56 1.25 1.25v5c0 .69-.56 1.25-1.25 1.25h-.7"
      strokeWidth="1.2"
    />
  </svg>
)

export const WindowControls: React.FC = () => {
  const t = useT(NS)
  const controls = getWindowControls()
  const [isMaximized, setIsMaximized] = useState(false)

  useEffect(() => {
    const c = getWindowControls()
    if (!c) return
    let mounted = true
    // A maximized-state probe can fail while the window is still settling;
    // it must never hide the controls, which are present as soon as the
    // shell bridge is.
    void c
      .isMaximized()
      .then((state) => {
        if (mounted) setIsMaximized(state)
      })
      .catch(() => undefined)
    const off = c.maximizedChanged.on(({ is_maximized }) => {
      if (mounted) setIsMaximized(is_maximized)
    })
    return () => {
      mounted = false
      off()
    }
  }, [])

  if (!controls) return null

  return (
    <div className="app-window-controls" data-no-drag>
      <button
        type="button"
        className="app-window-controls__button"
        onClick={() => void controls.minimize()}
        aria-label={t('window.minimize')}
      >
        <WindowMinimizeIcon size={14} />
      </button>
      <button
        type="button"
        className="app-window-controls__button"
        onClick={() => void (isMaximized ? controls.unmaximize() : controls.maximize())}
        aria-label={isMaximized ? t('window.restore') : t('window.maximize')}
      >
        {isMaximized ? <WindowRestoreIcon size={14} /> : <WindowMaximizeIcon size={14} />}
      </button>
      <button
        type="button"
        className="app-window-controls__button app-window-controls__button--close"
        onClick={() => void controls.close()}
        aria-label={t('window.close')}
      >
        <WindowCloseIcon size={14} />
      </button>
    </div>
  )
}
