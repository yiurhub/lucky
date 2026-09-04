/** org/ — persona / cron / tasks / permissions / gateway. Organisation-of-self:
 *  persona lifecycle, scheduled work (cron + tasks), the permission approval
 *  gate, and the messaging gateway. Mounted at
 *  /api/v1/{personas,cron,tasks,permissions,gateway,webhook/*,feishu/webhook}. */
import { Hono } from 'hono';
import personaRoute from './persona.js';
import cronRoute from './cron.js';
import tasksRoute from './tasks.js';
import permissionsRoute from './permissions.js';
import gatewayRoute from './gateway.js';

export const orgRouter = new Hono();
orgRouter.route('/api/v1/personas', personaRoute);
orgRouter.route('/api/v1/cron', cronRoute);
orgRouter.route('/api/v1/tasks', tasksRoute);
orgRouter.route('/api/v1/permissions', permissionsRoute);
// Gateway sub-app: /api/v1/gateway/* + /api/v1/webhook/* + /api/v1/feishu/webhook
orgRouter.route('/api/v1', gatewayRoute);
