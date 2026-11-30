/** Desktop tray menu contributions from host plugins. The shell reads the
 *  rows when the menu opens and sends a click back here to the owning plugin. */
import { Hono } from 'hono'
import { invokeTrayItem, listTrayItems } from '@lucky/plugin-host'

const app = new Hono()

app.get('/api/v1/tray/menu', c => c.json({ items: listTrayItems() }))

app.post('/api/v1/tray/click', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null
  if (typeof body?.id !== 'string' || body.id === '') return c.json({ error: 'id required' }, 400)
  const invoked = await invokeTrayItem(body.id)
  return invoked ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)
})

export default app
