// Agents window shell: Lucky's shared standard titlebar, and nothing below it.
// The dsh web app is not here — the main process attaches it as a child
// WebContentsView below this titlebar (src/agents-dsh.ts), so this
// document only ever draws the chrome and the waiting state, and the app keeps
// its own document (dsh draws no window chrome of its own, so nothing is being
// suppressed to make room for the titlebar).
//
// Two things leave this file:
//   - the titlebar's height, measured rather than assumed. It is padding-driven
//     (`.ui-titlebar`), so main positions the app view from the measurement
//     instead of mirroring a constant that could drift from the stylesheet.
//   - nothing else. Readiness is main's business; this shell only needs it to
//     decide whether to keep showing the waiting state.

import React, { useEffect, useRef, useState } from 'react'
import { LoadingIndicator, Titlebar } from '@lucky/ui-primitives'
import appIcon from '@lucky/assets/favicon.ico'
import { DSH_HOST_STATE_CHANNEL, type DshHostState } from '@lucky/contracts/dsh-host.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/** Agents shell — titlebar + waiting state, with the app view placed under it
 *  by the main process once the host reports ready. */
export function AgentsShell(): React.JSX.Element {
  const t = useT(NS)
  const [host, setHost] = useState<DshHostState | null>(null)
  const chromeRef = useRef<HTMLDivElement | null>(null)

  useEffect(
    () =>
      onShellEvent(DSH_HOST_STATE_CHANNEL, (payload) => {
        const next = (payload as DshHostState | null) ?? null
        // The watch republishes every poll so a shell that subscribes late
        // still gets the current state; an unchanged state must not re-render.
        setHost(prev => (prev?.generation === next?.generation && prev?.url === next?.url ? prev : next))
      }),
    [],
  )

  // Report the titlebar height once it is laid out, and again whenever it
  // changes (a font or zoom change moves it). Main cannot read the stylesheet.
  useEffect(() => {
    const el = chromeRef.current
    if (!el) return undefined
    const report = (): void => {
      void shell?.window.setTitlebarHeight(el.getBoundingClientRect().height)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [])

  return (
    <div className="agents-shell">
      <div ref={chromeRef}>
        {/* This window's OS chrome — the shell draws it, and the dsh app it
            hosts is only reachable through the shell anyway. */}
        {shell === null ? null : (
          <Titlebar
            variant="standard"
            title="Lucky Agents"
            icon={<img src={appIcon} alt="Lucky" draggable={false} />}
          />
        )}
      </div>
      <div className="agents-shell-body">
        {host ? null : (
          <div className="agents-shell-placeholder">
            <img
              src={appIcon}
              alt="Lucky"
              width={48}
              height={48}
              style={{ borderRadius: 10, marginBottom: 12 }}
              draggable={false}
            />
            <h1>Lucky Agents</h1>
            <p>
              <LoadingIndicator size={14} />
              {t('starting')}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
