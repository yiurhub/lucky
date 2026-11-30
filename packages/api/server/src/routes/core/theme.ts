/** The shared theme preference: lucky's durable file mirrored into dsh's
 *  `ui-theme` settings. Both hosts read and write it here; a dsh-side change
 *  arrives on the lucky bus as `theme:changed`. */
import { Hono } from 'hono'
import { getDshContextSync } from '@lucky/dsh-core/host.js'
import {
  installThemeSync, readThemePreference, writeThemePreference, type ThemeMode,
} from '@lucky/dsh-core/theme-sync.js'

const app = new Hono()

function modeOf(value: unknown): ThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

app.get('/api/v1/theme', async (c) => {
  const ctx = getDshContextSync()
  if (ctx) installThemeSync(ctx)
  return c.json({ mode: await readThemePreference(ctx) })
})

app.put('/api/v1/theme', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null
  const mode = modeOf(body?.mode)
  if (mode === null) return c.json({ error: 'mode must be light, dark, or system' }, 400)
  const ctx = getDshContextSync()
  if (ctx) installThemeSync(ctx)
  return c.json({ mode, synced: await writeThemePreference(ctx, mode) })
})

export default app
