/** Static HTTP surfaces the provider server still owns: health facts, provider
 *  preset icons and client-plugin bundles. Business data rides the RPC
 *  endpoint; these only carry bytes or a build-time manifest. */
import { readFile } from 'node:fs/promises'
import { healthFacts } from '@lucky/bootstrap'
import { getRegistryAdapter } from '@lucky/registry'
import { bundleUrl, listPlugins } from '@lucky/plugin-manager'
import { sendBytes, sendEmpty, sendJson, type HttpContext, type HttpRoute } from '@lucky/api-server/http.js'

function serveHealth(ctx: HttpContext): void {
  sendJson(ctx.res, 200, healthFacts())
}

function serveProviderIcon(ctx: HttpContext): void {
  const reg = getRegistryAdapter(ctx.params.source ?? '')
  const icon = reg?.icon?.(ctx.params.slug ?? '')
  if (!icon) {
    sendJson(ctx.res, 404, { error: 'Icon not found' })
    return
  }
  sendBytes(ctx.res, 200, new Uint8Array(icon.bytes), {
    'Content-Type': icon.contentType,
    'Cache-Control': 'no-cache',
  })
}

function serveClientPluginManifest(ctx: HttpContext): void {
  const rows = listPlugins().filter(plugin => plugin.file !== undefined)
  sendJson(ctx.res, 200, {
    plugins: rows.map(({ id, windows }) => ({
      id,
      url: bundleUrl(id),
      ...(windows === undefined ? {} : { windows }),
    })),
  })
}

async function serveClientPluginBundle(ctx: HttpContext): Promise<void> {
  const id = ctx.params.id ?? ''
  const row = listPlugins().find(plugin => plugin.id === id && plugin.file !== undefined)
  if (row?.file === undefined) {
    sendEmpty(ctx.res, 404)
    return
  }
  const file = await readFile(row.file).catch(() => null)
  if (!file) {
    sendEmpty(ctx.res, 404)
    return
  }
  sendBytes(ctx.res, 200, new Uint8Array(file), { 'Content-Type': 'text/javascript; charset=utf-8' })
}

export const coreRoutes: HttpRoute[] = [
  { method: 'GET', path: '/health', handler: serveHealth },
  { method: 'GET', path: '/media/providers/:source/:slug', handler: serveProviderIcon },
  { method: 'GET', path: '/client-plugins/manifest.json', handler: serveClientPluginManifest },
  { method: 'GET', path: '/client-plugins/:id/client.js', handler: serveClientPluginBundle },
]
