import { useState } from "react";
import { useInterval } from "../../ink/hooks/use-interval.js";

/** Self-contained elapsed-seconds counter. Complements
 *  `LoadingPrimitive.ElapsedTime` (which is thread-scoped and reads the last
 *  assistant message): this is for per-component timers such as a tool card
 *  whose lifetime starts at mount. `since` is captured once (mount ≈ start);
 *  the tick is a coarse 1s on the shared animation clock — terminal-appropriate
 *  and consolidated with every other timer. Returns 0 while inactive. */
export function useElapsed(active: boolean, since?: number): number {
  const [start] = useState(() => since ?? Date.now());
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => setNow(Date.now()), active ? 1000 : null);
  if (!active) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}
