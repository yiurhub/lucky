/** org/ — persona / permissions / gateway / memory. Organisation-of-self:
 *  persona lifecycle, the permission approval gate, the messaging gateway,
 *  and the memory-graph snapshot.
 *  Mounted at /api/v1/{personas,permissions,memory,gateway,webhook/*,feishu/webhook}.
 *  Scheduled work is dsh-native (session schedules + job_* tools). */
import { Hono } from 'hono';
import personaRoute from './persona.js';
import permissionsRoute from './permissions.js';
import gatewayRoute from './gateway.js';
import memoryRoute from './memory.js';

export const orgRouter = new Hono();
orgRouter.route('/api/v1/personas', personaRoute);
orgRouter.route('/api/v1/permissions', permissionsRoute);
orgRouter.route('/api/v1/memory', memoryRoute);
// Gateway sub-app: /api/v1/gateway/* + /api/v1/webhook/* + /api/v1/feishu/webhook
orgRouter.route('/api/v1', gatewayRoute);
