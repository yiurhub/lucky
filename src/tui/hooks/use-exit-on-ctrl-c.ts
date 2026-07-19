import { useCallback, useRef, useState } from "react";

const DOUBLE_PRESS_TIMEOUT_MS = 1500;

/** CC useExitOnCtrlCD parity — ctrl+c cancels a running turn (consumes the
 *  press via `onCtrlC` returning true); when idle the first press arms a
 *  pending exit and the second within DOUBLE_PRESS_TIMEOUT_MS exits. */
export function useExitOnCtrlC(
  onCtrlC: () => boolean,
  onExit: () => void,
): { handleCtrlC: () => void; exitState: { pending: boolean } } {
  const [pending, setPending] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const arm = useCallback(() => {
    setPending(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setPending(false), DOUBLE_PRESS_TIMEOUT_MS);
  }, []);

  const handleCtrlC = useCallback(() => {
    if (onCtrlC()) return; // consumed — a run was cancelled
    if (pending) onExit();
    else arm();
  }, [onCtrlC, onExit, pending, arm]);

  return { handleCtrlC, exitState: { pending } };
}