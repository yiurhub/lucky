// Process-wide in-flight cap. Slow handlers keep running; the next
// caller gets 503 when the cap is hit — never bleeds chat latency
// into read-only endpoints.

const DEFAULT_MAX_INFLIGHT = 64;
let maxInflight = DEFAULT_MAX_INFLIGHT;

let inFlight = 0;

export function setMaxInflight(n: number): void {
  if (n < 1) return;
  maxInflight = n;
}

export function getInFlight(): number {
  return inFlight;
}

/** Acquire a slot, run fn, release. Throws when the cap is hit. */
export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= maxInflight) throw new Error("server busy");
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}