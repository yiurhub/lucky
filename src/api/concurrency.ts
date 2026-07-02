// Process-wide in-flight request cap.
//
// When N slow requests (LLM chat, TTS, MCP probes) are running they
// each hold an async I/O slot on the kernel, but they're CPU-bounded
// on JSON parsing / BPE encoding during the chunk boundaries. Without
// a cap, a renderer that polls aggressively while a chat is streaming
// can stack dozens of those CPU work slices on the event loop and
// every other endpoint starts stalling.
//
// This semaphore is NOT a timeout. It doesn't reject slow handlers —
// it caps how many can be IN-FLIGHT at once. When the cap is hit the
// next caller gets a fast 503 ("server busy") and the slow request
// keeps running uninterrupted. The user-perceived effect: a backed-up
// chat queue never bleeds latency into the read-only endpoints.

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

/** Acquire a slot, run fn, release. Throws when the cap is hit so the
 *  Hono middleware can return 503 — preferring a fast rejection over
 *  queueing behind a slow LLM call. */
export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= maxInflight) {
    throw new Error("server busy");
  }
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}