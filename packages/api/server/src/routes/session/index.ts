/** session/ — session lifecycle (create/list/load/stats). Mounted at
 *  /api/v1/sessions. */
import { Hono } from 'hono';
import sessionsRoute from './sessions.js';

export const sessionRouter = new Hono();
sessionRouter.route('/api/v1/sessions', sessionsRoute);
