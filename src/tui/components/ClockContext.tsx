import React, { createContext, useState } from "react";
import { FRAME_INTERVAL_MS } from "@/tui/constants.js";

/** A single shared animation clock. Subscribers register an onChange callback
 *  and a `keepAlive` flag: the underlying setInterval only runs while at least
 *  one keepAlive subscriber exists, so animations are zero-cost when idle.
 *  Ported from Claude-Code src/ink/components/ClockContext.tsx; the
 *  terminal-focus blur-slowdown is dropped (npm ink has no focus signal — the
 *  clock always ticks at FRAME_INTERVAL_MS). */
export type Clock = {
  subscribe: (onChange: () => void, keepAlive: boolean) => () => void;
  now: () => number;
  setTickInterval: (ms: number) => void;
};

export function createClock(tickIntervalMs: number): Clock {
  const subscribers = new Map<() => void, boolean>();
  let interval: ReturnType<typeof setInterval> | null = null;
  let currentTickIntervalMs = tickIntervalMs;
  let startTime = 0;
  // Snapshot of the current tick's time, ensuring all subscribers in the same
  // tick see the same value (keeps animations synchronized).
  let tickTime = 0;

  function tick(): void {
    tickTime = Date.now() - startTime;
    for (const onChange of subscribers.keys()) {
      onChange();
    }
  }

  function updateInterval(): void {
    const anyKeepAlive = [...subscribers.values()].some(Boolean);
    if (anyKeepAlive) {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (startTime === 0) {
        startTime = Date.now();
      }
      interval = setInterval(tick, currentTickIntervalMs);
    } else if (interval) {
      clearInterval(interval);
      interval = null;
    }
  }

  return {
    subscribe(onChange, keepAlive) {
      subscribers.set(onChange, keepAlive);
      updateInterval();
      return () => {
        subscribers.delete(onChange);
        updateInterval();
      };
    },
    now() {
      if (startTime === 0) {
        startTime = Date.now();
      }
      // While ticking, return the synchronized tickTime so every subscriber in
      // the same tick sees the same value. When paused (no keepAlive
      // subscribers), return real-time to avoid a stale last-tick snapshot.
      if (interval && tickTime) {
        return tickTime;
      }
      return Date.now() - startTime;
    },
    setTickInterval(ms) {
      if (ms === currentTickIntervalMs) return;
      currentTickIntervalMs = ms;
      updateInterval();
    },
  };
}

export const ClockContext = createContext<Clock | null>(null);

/** Own component so the root doesn't re-render when the clock is created. The
 *  clock value is stable (created once via useState), so the provider never
 *  causes consumer re-renders on its own. Ported from CC ClockProvider; the
 *  useTerminalFocus effect is omitted (npm ink has no focus signal). */
export function ClockProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  const [clock] = useState(() => createClock(FRAME_INTERVAL_MS));
  return <ClockContext.Provider value={clock}>{children}</ClockContext.Provider>;
}
