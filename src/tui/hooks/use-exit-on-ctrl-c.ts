import { useCallback, useRef, useState } from "react";

/** CC `DOUBLE_PRESS_TIMEOUT_MS` (hooks/useDoublePress.ts:6) — window in which a
 *  second ctrl+c confirms exit. */
export const DOUBLE_PRESS_TIMEOUT_MS = 800;

export type ExitState = {
  pending: boolean;
  keyName: "Ctrl-C" | null;
};

/**
 * CC `useExitOnCtrlCD` (hooks/useExitOnCtrlCD.ts) + `useDoublePress`
 * (hooks/useDoublePress.ts), adapted to lucky's single `useInput`. Returns a
 * handler to call on ctrl+c and the `{ pending, keyName }` state to render.
 *
 * Behavior mirrors CC (JSDoc lines 28-30 of useExitOnCtrlCD.ts): `onInterrupt`
 * runs first; if it returns true the press is consumed (a running turn is
 * cancelled, no exit prompt). Otherwise the time-based double-press fires —
 * first press flips `pending` (render "Press Ctrl-C again to exit"), second
 * press within 800ms calls `onExit`. Pending auto-clears when the window
 * elapses.
 */
export function useExitOnCtrlC(onInterrupt: () => boolean, onExit: () => void): {
  handleCtrlC: () => void;
  exitState: ExitState;
  resetPending: () => void;
} {
  const [exitState, setExitState] = useState<ExitState>({ pending: false, keyName: null });
  // CC useDoublePress refs (lastPressRef, timeoutRef).
  const lastPressRef = useRef(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Keep the latest interrupt/exit callbacks without resubscribing the keymap.
  const onInterruptRef = useRef(onInterrupt);
  const onExitRef = useRef(onExit);
  onInterruptRef.current = onInterrupt;
  onExitRef.current = onExit;

  const handleCtrlC = useCallback(() => {
    if (onInterruptRef.current()) return; // running turn consumes the press
    const now = Date.now();
    const isDoublePress =
      now - lastPressRef.current <= DOUBLE_PRESS_TIMEOUT_MS && timeoutRef.current !== undefined;
    if (isDoublePress) {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = undefined;
      setExitState({ pending: false, keyName: null });
      onExitRef.current();
      return;
    }
    setExitState({ pending: true, keyName: "Ctrl-C" });
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      setExitState({ pending: false, keyName: null });
      timeoutRef.current = undefined;
    }, DOUBLE_PRESS_TIMEOUT_MS);
    lastPressRef.current = now;
  }, []);

  const resetPending = useCallback(() => setExitState({ pending: false, keyName: null }), []);

  return { handleCtrlC, exitState, resetPending };
}
