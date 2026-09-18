/** chat/ — main agent SSE + per-agent dispatch. Mounted at /api/v1/chat and
 *  /api/v1/agents. */
import { Hono } from 'hono';
import chatRoute from './chat.js';
import agentsRoute from './agents.js';

export const chatRouter = new Hono();
chatRouter.route('/api/v1/chat', chatRoute);
chatRouter.route('/api/v1/agents', agentsRoute);
