// Process-wide in-flight cap. Throws when at limit so the Hono
// middleware can return 503. Long-running streaming routes (chat SSE)
// should not be wrapped — the cap is for short-lived read endpoints.

const MAX_INFLIGHT = 64;
let inFlight = 0;

export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_INFLIGHT) throw new Error("server busy");
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}
