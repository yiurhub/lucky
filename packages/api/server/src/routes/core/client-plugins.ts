/** Lucky plugins: packages tagged `lucky-agent` in the active dsh profile
 *  (`$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop`). This is a
 *  different kind from the workspace `plugins/` dsh plugin packages, which
 *  compose the dsh tree and are never discovered here. The manifest is the
 *  manager's installed list; each bundle is served from the package's own
 *  `exports["./client"]` file. */
import { readFile } from 'node:fs/promises'
import { Hono } from 'hono'
import { bundleUrl, listPlugins } from '@lucky/plugin-manager'

const app = new Hono()

app.get('/api/v1/client-plugins', (c) => {
  const rows = listPlugins().filter(plugin => plugin.file !== undefined)
  return c.json({
    plugins: rows.map(({ id, windows }) => ({
      id,
      url: bundleUrl(id),
      ...(windows === undefined ? {} : { windows }),
    })),
  })
})

app.get('/client-plugins/:id/client.js', async (c) => {
  const id = c.req.param('id')
  const row = listPlugins().find(plugin => plugin.id === id && plugin.file !== undefined)
  if (row?.file === undefined) return c.notFound()
  const file = await readFile(row.file).catch(() => null)
  if (!file) return c.notFound()
  return c.body(new Uint8Array(file), 200, { 'Content-Type': 'text/javascript; charset=utf-8' })
})

export default app
