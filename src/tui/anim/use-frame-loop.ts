import { useEffect, useRef } from "react";

/** Single source of timer-driven re-renders. Calls `fn` every `intervalMs`
 *  while `active` is true; the interval is cleared on idle or unmount so no
 *  animation ticks while a component is off-screen or done. All timed UI in
 *  the TUI routes through this — no ad-hoc `setInterval` in components. */
export function useFrameLoop(active: boolean, intervalMs: number, fn: () => void): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => fnRef.current(), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
}
