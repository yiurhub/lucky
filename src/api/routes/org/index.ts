/** org/ — persona / cron / tasks / permissions. Organisation-of-self:
 *  persona lifecycle, scheduled work (cron + tasks), and the permission
 *  approval gate. Mounted at /api/v1/{personas,cron,tasks,permissions}. */
import { Hono } from 'hono';
import personaRoute from './persona.js';
import cronRoute from './cron.js';
import tasksRoute from './tasks.js';
import permissionsRoute from './permissions.js';
import checkpointsRoute from './checkpoints.js';

export const orgRouter = new Hono();
orgRouter.route('/api/v1/personas', personaRoute);
orgRouter.route('/api/v1/cron', cronRoute);
orgRouter.route('/api/v1/tasks', tasksRoute);
orgRouter.route('/api/v1/permissions', permissionsRoute);
orgRouter.route('/api/v1/checkpoints', checkpointsRoute);
