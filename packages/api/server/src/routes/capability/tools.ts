import { errorMessage } from '@lucky/util-core/errors.js'
// Tools — list / toggle.
//
// The list is the embedded dsh host's root tool registry — everything the
// plugins register, including the mcp-client rows under
// `mcp__<server>__<tool>`. The agent-preset catalog (bash / read / …) mounts
// per session, so it is not enumerable from here.
//
// Toggle persists to ~/.lucky/tools.json.

import { mkdir, writeFile, readFile } from 'fs/promises'
import { join } from 'path'
import { Hono } from 'hono'
import { z } from 'zod'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { snapshotExternalServers } from '@lucky/mcp/index.js'
import { getLuckyDir } from '@lucky/home-paths'
import { dispatch, EVENTS } from '@lucky/events'
import { cachedJson, cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('tools-route')

const TOOLS_FILE = join(getLuckyDir(), 'tools.json')

/** Structural face of the dsh tools registry — the real type lives in
 *  @deepseek-ai/dsh-tools (peer-only); lucky src stays decoupled from it. */
interface DshToolsFace {
  schemas(): Array<{ name: string; description?: string }>
}

/** Structural face of a plugin's tool-registration service. The declarations
 *  live in the plugin (the Live2D ones in the desktop app, compiled into the
 *  plugin's own lib at build time), so they are read off the service rather
 *  than imported here. */
interface ToolDeclarationsFace {
  list(): Array<{ name: string; description: string }>
}

/** One row per registration bridge: the service it provides and the console
 *  source its tools group under. */
const DECLARATION_SERVICES: Array<[service: string, source: 'builtin' | 'mcp' | 'live2d']> = [
  ['luckyLive2dTools', 'live2d'],
  ['luckyToolMcp', 'builtin'],
  ['luckyToolPersona', 'builtin'],
]

/** Every bridge's declared tools, for the console's grouping and for the rows
 *  of tools the store has turned off. Empty until the host is ready. */
async function declaredTools(): Promise<Array<{ name: string; description: string; source: 'builtin' | 'mcp' | 'live2d' }>> {
  if (!isAgentRuntimeReady()) return []
  try {
    const ctx = (await getAgentContext()) as unknown as { get(name: string): ToolDeclarationsFace | undefined }
    const declared: Array<{ name: string; description: string; source: 'builtin' | 'mcp' | 'live2d' }> = []
    for (const [service, source] of DECLARATION_SERVICES) {
      for (const t of ctx.get(service)?.list() ?? []) declared.push({ ...t, source })
    }
    return declared
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'tool declarations unavailable')
    return []
  }
}

/** The model-facing tool set, read live off the dsh host. Empty until the host
 *  is ready — awaiting an unbooting context would stall the route. */
async function liveTools(): Promise<Array<{ name: string; description?: string }>> {
  if (!isAgentRuntimeReady()) return []
  try {
    const ctx = (await getAgentContext()) as unknown as { tools?: DshToolsFace }
    return ctx.tools?.schemas() ?? []
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh tool list unavailable')
    return []
  }
}

interface ToolState {
  enabled: Record<string, boolean>
}

async function loadState(): Promise<ToolState> {
  return cachedJson<ToolState>('tools:state', TOOLS_FILE, async () => {
    try {
      return JSON.parse(await readFile(TOOLS_FILE, 'utf-8')) as ToolState
    } catch {
      return { enabled: {} }
    }
  })
}

// Serialise writes so concurrent toggles don't interleave on the
// file (Windows file locking rejects overlapping writes).
let saveQueue: Promise<void> = Promise.resolve()
function saveState(s: ToolState): Promise<void> {
  const next = saveQueue.then(async () => {
    await mkdir(getLuckyDir(), { recursive: true })
    await writeFile(TOOLS_FILE, JSON.stringify(s, null, 2))
    invalidate('tools:state')
    invalidate('tools:list')
    return
  })
  saveQueue = next.catch(() => undefined)
  return next
}

const app = new Hono()

app.get('/', async (c) => {
  // Pre-serialise so cache hits skip both the file read and JSON.stringify.
  const body = await cachedJsonString('tools:list', [TOOLS_FILE], async () => {
    const state = await loadState()
    // Attribution: an mcp-client row reports its own namespaced tool names,
    // so the prefix never has to be re-parsed here.
    const mcpServers = new Map<string, string>()
    for (const s of await snapshotExternalServers()) for (const n of s.toolNames) mcpServers.set(n, s.name)
    const declared = await declaredTools()
    const declaredSource = new Map(declared.map(t => [t.name, t.source]))
    const list = (await liveTools()).map((t) => {
      const mcpServer = mcpServers.get(t.name)
      // Bridged tools register like any other lucky tool; the console groups
      // them by their own source, so name them here.
      const source: 'builtin' | 'mcp' | 'live2d' = mcpServer ? 'mcp' : (declaredSource.get(t.name) ?? 'builtin')
      return {
        name: t.name,
        description: t.description,
        enabled: state.enabled[t.name] ?? true,
        source,
        ...(mcpServer ? { mcpServer } : {}),
      }
    })
    // A tool the store turned off is not registered, so the registry list above
    // does not contain it — list it from the declarations, or the console could
    // never show it back to be re-enabled.
    const listed = new Set(list.map(t => t.name))
    for (const t of declared) {
      if (listed.has(t.name)) continue
      list.push({
        name: t.name,
        description: t.description,
        enabled: state.enabled[t.name] ?? true,
        source: t.source,
      })
    }
    return { tools: list, enabled: state.enabled }
  })
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

const ToggleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
})

/** Push the toggle to every registration bridge — a disabled tool must leave
 *  the model-facing catalog now, not at the next restart. Each bridge is the
 *  plugin's own service (routes and plugins can load different copies of
 *  lucky's modules, so no shared event emitter). */
async function syncToolRegistrations(): Promise<void> {
  if (!isAgentRuntimeReady()) return
  try {
    const ctx = (await getAgentContext()) as unknown as { get(name: string): { sync(): Promise<void> } | undefined }
    for (const [service] of DECLARATION_SERVICES) await ctx.get(service)?.sync()
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'tool registration sync failed')
  }
}

app.post('/toggle', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = ToggleSchema.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  const state = await loadState()
  state.enabled[parsed.data.name] = parsed.data.enabled
  // The write settles before the registration re-sync — the sync reads the
  // store back, so a queued write would hand it the previous toggle.
  await saveState(state)
  await syncToolRegistrations()
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, 'tool toggled')
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled })
  return c.json({ ok: true })
})

export default app
