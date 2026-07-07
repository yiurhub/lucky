import { useState } from "react";
import { useFrameLoop } from "./use-frame-loop.js";

/** Self-contained elapsed-seconds counter. Complements
 *  `LoadingPrimitive.ElapsedTime` (which is thread-scoped and reads the last
 *  assistant message): this is for per-component timers such as a tool card
 *  whose lifetime starts at mount. `since` is captured once (mount ≈ start);
 *  the tick is a coarse 1s — terminal-appropriate and cheap. Returns 0 while
 *  inactive. */
export function useElapsed(active: boolean, since?: number): number {
  const [start] = useState(() => since ?? Date.now());
  const [now, setNow] = useState(() => Date.now());
  useFrameLoop(active, 1000, () => setNow(Date.now()));
  if (!active) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}
