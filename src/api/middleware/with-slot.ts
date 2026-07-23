import type { MiddlewareHandler } from "hono";
import { withSlot } from "@/api/concurrency.js";

/** Wrap every request in the process-wide in-flight semaphore (`withSlot`).
 *  Two paths bypass: `/api/v1/chat` and per-peer `/api/v1/agents/:name/messages`
 *  — both are long-running streams that the chat/TTS backpressure model
 *  intentionally exempts so they can't starve read-only endpoints. Slot
 *  overflow returns 503 with a fixed retry message. */
export const withSlotMiddleware: MiddlewareHandler = async (c, next) => {
  if (
    c.req.path.startsWith("/api/v1/chat") ||
    !!c.req.path.match(/^\/api\/v1\/agents\/[^/]+\/messages$/)
  ) {
    return next();
  }
  try {
    return await withSlot(() => next());
  } catch (e: any) {
    if (e?.message === "server busy") return c.json({ error: "Server busy, retry shortly" }, 503);
    throw e;
  }
};