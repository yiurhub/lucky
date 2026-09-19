import { errorMessage } from '@lucky/util-core/errors.js'
import type { MiddlewareHandler } from 'hono'
import { withSlot } from '../concurrency.js'

/** Wrap every request in the process-wide in-flight semaphore (`withSlot`).
 *  `/api/v1/chat` (and the agent turns that now share it) is a long-running
 *  stream that the chat/TTS backpressure model intentionally exempts so it
 *  can't starve read-only endpoints. Slot overflow returns 503 with a fixed
 *  retry message. */
export const withSlotMiddleware: MiddlewareHandler = async (c, next) => {
  if (c.req.path.startsWith('/api/v1/chat')) {
    return next()
  }
  try {
    await withSlot(() => next()); return
  } catch (e) {
    if (errorMessage(e) === 'server busy') return c.json({ error: 'Server busy, retry shortly' }, 503)
    throw e
  }
}
