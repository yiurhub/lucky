// Agents window shell: shared standard titlebar + the dsh web UI in an
// iframe. The window is frameless (LIVE2D_CHROME) so every Lucky window
// shares one titlebar; the dsh page itself is untouched — it loads in a
// sandboxed same-origin-ish frame pointed at the host port.
//
// Readiness flow: poll GET /api/v1/dsh/info until {ready, port}, then point
// the iframe at http://127.0.0.1:<port>. Until then the body shows a
// launching state. The main-process token bridge still works — it reads
// computed styles from the dsh page inside this window's iframe via
// webContents.executeJavaScript, which crosses frames.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Titlebar } from '@renderer/ui/primitives';

function getApiBaseUrl(): string {
  const override = localStorage.getItem('lucky:api-base-url');
  return override || 'http://127.0.0.1:14521';
}

/** Reload the frame when it's older than this, or when the host port moves.
 *  The iframe's document is cross-origin to this shell, so a soft
 *  location.reload() is off-limits — a remount re-navigates fresh instead,
 *  which also drops the session-cached combo from a bad host generation. */
const STALE_MS = 5 * 60_000;

interface DshInfo {
  ready?: boolean;
  port?: number | null;
  /** Tokened root URL — dsh web requires browser-session auth, so the frame
   *  must load this (token exchange mints the 30-day cookie), not the bare
   *  origin. Absent on hosts before the auth bridge existed. */
  authUrl?: string | null;
}

/** Agents shell — titlebar + launching placeholder → dsh iframe. */
export function AgentsShell(): React.JSX.Element {
  const [dshUrl, setDshUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const loadedRef = useRef<{ port: number | null; at: number }>({ port: null, at: 0 });

  /** Point the iframe at the host; `remount` recreates the frame element.
   *  Always re-carries the token — every fresh navigation needs it (the
   *  exchange redirects to a clean `/`, the cookie carries the session). */
  const load = useCallback((port: number, remount: boolean, authUrl?: string | null): void => {
    loadedRef.current = { port, at: Date.now() };
    setDshUrl(authUrl || `http://127.0.0.1:${port}`);
    if (remount) setFrameKey((k) => k + 1);
  }, []);

  // One readiness/self-heal check: first ready port mounts the frame; later
  // checks remount it when the port moved or the loaded document went stale.
  useEffect(() => {
    let disposed = false;
    const check = async (): Promise<void> => {
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/v1/dsh/info`);
        if (res.ok) {
          const data = (await res.json()) as DshInfo;
          const port = data.port ?? null;
          if (data.ready && typeof port === 'number' && port > 0 && !disposed) {
            if (dshUrl === null) load(port, false, data.authUrl);
            else if (port !== loadedRef.current.port || Date.now() - loadedRef.current.at > STALE_MS) {
              load(port, true, data.authUrl);
            }
            return;
          }
        }
      } catch {
        /* backend not up yet — keep polling */
      }
      if (!disposed && dshUrl === null) setTimeout(() => void check(), 2000);
    };
    void check();
    return () => {
      disposed = true;
    };
  }, [dshUrl, load]);

  // Self-heal on every show/focus of the window: remount when stale or the
  // host port changed, so a cached bad load never outlives the window.
  useEffect(() => {
    if (dshUrl === null) return;
    const onFocus = (): void => {
      const age = Date.now() - loadedRef.current.at;
      if (age <= STALE_MS) return;
      void (async () => {
        try {
          const res = await fetch(`${getApiBaseUrl()}/api/v1/dsh/info`);
          const data = res.ok ? ((await res.json()) as DshInfo) : null;
          const port = data?.port ?? null;
          if (typeof port === 'number' && port > 0) load(port, true, data?.authUrl);
        } catch {
          /* host down — keep the current frame; next focus retries */
        }
      })();
    };
    window.addEventListener('focus', onFocus);
    const id = setInterval(onFocus, 60_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(id);
    };
  }, [dshUrl, load]);

  // Surface load failures (backend down mid-session) without losing the bar.
  useEffect(() => {
    if (!dshUrl) return;
    const timer = setTimeout(() => setFailed(true), 15000);
    return () => clearTimeout(timer);
  }, [dshUrl]);

  return (
    <div className="agents-shell">
      <Titlebar
        variant="standard"
        title="Lucky Agents"
        icon={<img src={`${import.meta.env.BASE_URL}favicon.ico`} alt="Lucky" draggable={false} />}
      />
      <div className="agents-shell-body">
        {dshUrl ? (
          <iframe
            key={frameKey}
            src={dshUrl}
            className="agents-shell-frame"
            title="Lucky Agents"
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div className="agents-shell-placeholder">
            <img
              src={`${import.meta.env.BASE_URL}favicon.ico`}
              alt="Lucky"
              width={48}
              height={48}
              style={{ borderRadius: 10, marginBottom: 12 }}
              draggable={false}
            />
            <h1>Lucky Agents</h1>
            <p>{failed ? 'dsh host 未就绪 — 请确认后端服务已启动' : '正在启动 Lucky Agents（deepseek-harness）…'}</p>
          </div>
        )}
      </div>
    </div>
  );
}
