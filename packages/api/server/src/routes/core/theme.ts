/** The shared theme preference: lucky's durable file, mirrored into the
 *  connected agent's own theme setting through `ctx.themeSync`. A change made
 *  in the engine's UI is relayed by the agent adapter plugin onto lucky's bus
 *  as `theme:changed`; a lucky-side write announces itself the same way. */

import { Hono } from 'hono'
import { bus } from '@lucky/events'
import { readThemePreference, writeThemePreference } from '@lucky/settings/theme.js'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { AgentThemeMode, AgentThemeService } from '@lucky/agent-contract'

const app = new Hono()

function modeOf(value: unknown): AgentThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

/** The engine's theme mirror; absent while the engine boots or when the
 *  integration has no theme setting of its own. */
async function themeSync(): Promise<AgentThemeService | undefined> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    return (await getAgentContext()).themeSync
  } catch {
    return undefined
  }
}

app.get('/api/v1/theme', async (c) => {
  const engine = await themeSync()
  const mode = await readThemePreference() ?? (engine ? await engine.read() : null)
  return c.json({ mode })
})

app.put('/api/v1/theme', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null
  const mode = modeOf(body?.mode)
  if (mode === null) return c.json({ error: 'mode must be light, dark, or system' }, 400)
  await writeThemePreference(mode).catch(() => undefined)
  const engine = await themeSync()
  const synced = engine ? await engine.write(mode) : false
  // Every window follows the same bus event — not only the window that made
  // the change and whatever local storage events Electron chooses to fire.
  bus.emit('theme:changed', { mode })
  return c.json({ mode, synced })
})

export default app
