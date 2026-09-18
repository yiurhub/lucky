import { cors } from 'hono/cors';

/** CORS for the local-only Lucky API. The HTTP server binds 127.0.0.1 by
 *  default; the Electron renderer hits it from the same machine, but the
 *  live2d shell may proxy cross-origin when embedded in a remote bridge.
 *  `*` is fine because nothing exposed here carries user credentials and
 *  all routes are auth-checked against the bind port. */
export const corsMiddleware = cors();
