// Agents window shell: shared standard titlebar + the dsh web UI in an
// iframe. The window is frameless (LIVE2D_CHROME) so every Lucky window
// shares one titlebar; the dsh page itself is untouched — it loads in a
// sandboxed same-origin-ish frame pointed at the host port.
//
// The main process owns the host watch and publishes the state this shell loads
// (`DSH_HOST_STATE_CHANNEL`, shared contract): dsh's own desktop shell works
// the same way — backend state is pushed to the window and the app URL is
// loaded only once the backend reports ready. Nothing here polls, and the dsh
// page never reloads itself (its client only reconnects the event stream).
// The main-process token bridge still works — it reads computed styles from
// the dsh page inside this window's iframe via webContents.executeJavaScript,
// which crosses frames.

import React, { useEffect, useState } from 'react';
import { Titlebar } from '@renderer/ui/primitives';
import luckyIcon from '@renderer/brand';
import { DSH_HOST_STATE_CHANNEL, type DshHostState } from '@shared/dsh-host';

/** Agents shell — titlebar + launching placeholder → the dsh frame the main
 *  process points it at. */
export function AgentsShell(): React.JSX.Element {
  const [host, setHost] = useState<DshHostState | null>(null);

  useEffect(
    () =>
      window.lucky.events.on(DSH_HOST_STATE_CHANNEL, (payload) => {
        const next = (payload as DshHostState | null) ?? null;
        // The watch republishes every poll so a shell that subscribes late
        // still gets the current state; an unchanged state must not touch the
        // frame (dsh's own shell dedupes its navigation the same way).
        setHost((prev) => (prev?.generation === next?.generation && prev?.url === next?.url ? prev : next));
      }),
    []
  );

  return (
    <div className="agents-shell">
      <Titlebar
        variant="standard"
        title="Lucky Agents"
        icon={<img src={luckyIcon} alt="Lucky" draggable={false} />}
      />
      <div className="agents-shell-body">
        {host ? (
          // Keyed by the boot generation: a restarted host answers this state
          // with the new tree's own tokened URL, so the frame element is
          // replaced and re-authenticates instead of navigating inside the
          // stale one.
          <iframe
            key={host.generation}
            src={host.url}
            className="agents-shell-frame"
            title="Lucky Agents"
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div className="agents-shell-placeholder">
            <img
              src={luckyIcon}
              alt="Lucky"
              width={48}
              height={48}
              style={{ borderRadius: 10, marginBottom: 12 }}
              draggable={false}
            />
            <h1>Lucky Agents</h1>
            <p>正在启动 Lucky Agents（deepseek-harness）…</p>
          </div>
        )}
      </div>
    </div>
  );
}
