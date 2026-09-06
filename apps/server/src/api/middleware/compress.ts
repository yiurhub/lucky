import { compress } from 'hono/compress';

/** Gzip/Brotli on every response. SSE streams (chat/agents/messages)
 *  return text/event-stream which compress would mangle — but Hono's
 *  compress middleware already excludes streaming content types. */
export const compressMiddleware = compress();
