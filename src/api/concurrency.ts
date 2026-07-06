// Process-wide in-flight cap. Throws on overflow so the Hono
// middleware can map to 503. Long-running streaming routes
// (chat SSE) bypass the cap — capping them would 503 the user's
// own stream under load.

const MAX_INFLIGHT = 64;

export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= MAX_INFLIGHT) throw new Error("server busy");
  inflight++;
  try {
    return await fn();
  } finally {
    inflight--;
  }
}

let inflight = 0;
