/** The shared theme preference is the connected agent's own setting, read and
 *  written through `ctx.themeSync` — lucky keeps no theme store of its own.
 *  A write announces the new mode on lucky's bus before the engine's settings
 *  write settles, so every window switches immediately; the adapter's watch
 *  echoes the same mode when the write lands (a no-op for windows already on
 *  it). */

import { Hono } from 'hono'
import { bus } from '@lucky/events'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { AgentThemeMode, AgentThemeService } from '@lucky/agent-contract'

const app = new Hono()

function modeOf(value: unknown): AgentThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

/** The engine's theme setting; absent while the engine boots or when the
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
  const mode = engine ? await engine.read() : null
  return c.json({ mode })
})

app.put('/api/v1/theme', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null
  const mode = modeOf(body?.mode)
  if (mode === null) return c.json({ error: 'mode must be light, dark, or system' }, 400)
  const engine = await themeSync()
  if (!engine) return c.json({ error: 'agent theme setting unavailable' }, 503)
  // Every window follows the same bus event first; the settings write settles
  // behind it instead of gating the switch.
  bus.emit('theme:changed', { mode })
  const synced = await engine.write(mode)
  return c.json({ mode, synced })
})

export default app
