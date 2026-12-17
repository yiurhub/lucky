/** Re-export the four Hono middlewares the API server wires up in fixed
 *  order. Extracted from `server.ts` so the wire-up stays a one-liner and
 *  each middleware is individually testable. */
export { corsMiddleware } from './cors.js'
export { compressMiddleware } from './compress.js'
export { slowLogMiddleware } from './slow-log.js'
export { withSlotMiddleware } from './with-slot.js'
export { webAuthMiddleware, isWebAuthenticated } from './web-auth.js'
