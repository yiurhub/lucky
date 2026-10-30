/** core/ — health + admin/config + registry/model/provider + usage aggregate + dsh host.
 *  Mounted at the API root: /health, /api/v1/config, /api/v1/registries,
 *  /api/v1/models, /api/v1/providers, /api/v1/usage, /api/v1/dsh,
 *  /api/v1/client-plugins + /client-plugins/*. Read-only + admin. */
import { Hono } from 'hono'
import healthRoute from './health.js'
import configRoute from './config.js'
import registryRoute from './registry.js'
import modelRoute from './model.js'
import providerRoute from './provider.js'
import usageRoute from './usage.js'
import dshRoute from './dsh.js'
import clientPluginsRoute from './client-plugins.js'

export const coreRouter = new Hono()
coreRouter.route('/health', healthRoute)
coreRouter.route('/api/v1/config', configRoute)
coreRouter.route('/api/v1/registries', registryRoute)
coreRouter.route('/api/v1/models', modelRoute)
coreRouter.route('/api/v1/providers', providerRoute)
coreRouter.route('/api/v1/usage', usageRoute)
coreRouter.route('/api/v1/dsh', dshRoute)
// Declares both prefixes itself: the manifest endpoint and the bundle path the
// web document's wildcard must not swallow.
coreRouter.route('/', clientPluginsRoute)
