/** The shared theme preference: lucky's durable file, mirrored into the
 *  connected agent's own theme setting through `ctx.themeSync`. A change made
 *  in the engine's UI arrives through that seam's watch and lands on lucky's
 *  bus as `theme:changed`. */

import { Hono } from 'hono'
import { bus } from '@lucky/events'
import { readThemePreference, writeThemePreference } from '@lucky/settings/theme.js'
import { getAgentContext, getAgentRuntimeInfo, isAgentRuntimeReady } from '@lucky/agent-runtime'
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
    const service = (await getAgentContext()).themeSync
    if (service?.watch !== undefined) ensureRelay(service)
    return service
  } catch {
    return undefined
  }
}

/** One relay per engine tree: an engine-side flip persists lucky's file and
 *  tells every window, the same two steps a lucky-side write performs. Keyed
 *  by generation — a service read hands out a fresh cordis proxy each time, so
 *  identity cannot gate the subscription. */
let relayedGeneration: number | undefined

function ensureRelay(service: AgentThemeService): void {
  if (service.watch === undefined) return
  const generation = getAgentRuntimeInfo().generation
  if (relayedGeneration === generation) return
  relayedGeneration = generation
  service.watch((mode) => {
    void writeThemePreference(mode).catch(() => undefined)
    bus.emit('theme:changed', { mode })
  })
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
  return c.json({ mode, synced: engine ? await engine.write(mode) : false })
})

export default app
