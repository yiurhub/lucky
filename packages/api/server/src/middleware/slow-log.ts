import type { MiddlewareHandler } from 'hono';
import logger from '@lucky/util-core/logger.js';

const log = logger('http');

/** Log a `slow/err` warning for any request that takes >50 ms or returns
 *  ≥400. Keeps boot-screen output honest (a healthy boot should be all
 *  green, so a single `slow/err` line points at the offender). */
export const slowLogMiddleware: MiddlewareHandler = async (c, next) => {
  const start = performance.now();
  await next();
  const ms = performance.now() - start;
  if (ms > 50 || c.res.status >= 400) {
    log.warn({ method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(ms) }, 'slow/err');
  }
};
