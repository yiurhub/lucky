import { useEffect, useRef } from 'react';

/** Run `fn` every `intervalMs` while the document is visible.
 *  Pauses on `document.visibilitychange → hidden` (and on unmount)
 *  and resumes with one catch-up tick when the document becomes
 *  visible again, so an occluded tab doesn't accumulate stale
 *  fetches while the user can't see them.
 *
 *  The latest `fn` is held in a ref so the caller can pass an
 *  inline closure that captures current state (range / scope /
 *  sessionId) without restarting the timer on every render.
 *
 *  Designed for second-level freshness on the settings panels —
 *  Sessions (2s, list of N session stats) and Usage (3s, a single
 *  aggregate). The exact interval is the caller's choice. */
export function usePolling(fn: () => void, intervalMs: number): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = (): void => {
      if (document.hidden) return;
      fnRef.current();
    };
    const start = (): void => {
      if (timer !== null) return;
      timer = setInterval(tick, intervalMs);
    };
    const stop = (): void => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };
    const onVisibility = (): void => {
      if (document.hidden) {
        stop();
        return;
      }
      tick();
      start();
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs]);
}
