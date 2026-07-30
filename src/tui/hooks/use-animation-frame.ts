import { useContext, useEffect, useState } from "react";
import { ClockContext } from "@/tui/components/ClockContext.js";

/** Synchronized animation hook backed by the single shared Clock. Returns the
 *  elapsed animation time in ms, updating at most every `intervalMs`. Pass
 *  `null` to pause (unsubscribes so no ticks fire). Subscribes with
 *  keepAlive:true, so a visible animation is what drives the clock.
 *
 *  Ported from Claude-Code src/ink/hooks/use-animation-frame.ts. CC returns
 *  `[viewportRef, time]` where the ref feeds per-row offscreen detection via
 *  its custom ink fork; npm ink exposes no per-element viewport, so the ref is
 *  dropped and only `time` is returned (animations are treated as always
 *  visible — the offscreen pause is a CC-ink-fork optimization with no npm-ink
 *  equivalent). */
export function useAnimationFrame(intervalMs: number | null = 16): number {
  const clock = useContext(ClockContext);
  const [time, setTime] = useState(() => clock?.now() ?? 0);

  useEffect(() => {
    if (!clock || intervalMs === null) return;

    let lastUpdate = clock.now();
    const onChange = (): void => {
      const now = clock.now();
      if (now - lastUpdate >= intervalMs) {
        lastUpdate = now;
        setTime(now);
      }
    };

    // keepAlive: true — visible animations drive the clock.
    return clock.subscribe(onChange, true);
  }, [clock, intervalMs]);

  return time;
}
