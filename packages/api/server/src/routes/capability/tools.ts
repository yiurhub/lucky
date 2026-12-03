import { errorMessage } from '@lucky/util-core/errors.js'
// Tools — list / toggle.
//
// The console lists LUCKY's tools only: the names its own bridges declare
// (Live2D, persona, memory) plus the MCP tools of servers configured through
// lucky's MCP page (`mcp__<server>__<tool>`). Everything else in the embedded
// agent's root registry — dsh builtins, todo, team tasks, subagents, jobs,
// web… — belongs to the agent layer and is filtered out; the agent-preset
// catalog (bash / read / …) is per-session and not enumerable from here.
//
// Toggle persists to ~/.lucky/tools.json and only the declaration bridges
// honor it.

import { mkdir, writeFile, readFile } from 'fs/promises'
import { join } from 'path'
import { Hono } from 'hono'
import { z } from 'zod'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { agentMcpServerNames } from '@lucky/mcp/index.js'
import { getLuckyDir } from '@lucky/home-paths'
import { dispatch, EVENTS } from '@lucky/events'
import { cachedJson, cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('tools-route')

const TOOLS_FILE = join(getLuckyDir(), 'tools.json')

/** Structural face of a plugin's tool-registration service. The declarations
 *  live in the plugin (the Live2D ones in the desktop app, compiled into the
 *  plugin's own lib at build time), so they are read off the service rather
 *  than imported here. */
interface ToolDeclarationsFace {
  list(): Array<{ name: string; description: string }>
}

/** One row per lucky-owned tool set: the service it provides, the console
 *  source its tools group under, and whether lucky's store can switch it.
 *  Only these tools (plus MCP servers configured through the MCP page) are
 *  lucky's catalog — engine builtins (read/write/bash, todo, team tasks,
 *  subagents, jobs…) belong to the agent layer and never list here. */
const DECLARATION_SERVICES: Array<{
  service: string
  source: 'builtin' | 'live2d'
  toggleable: boolean
}> = [
  { service: 'luckyLive2dTools', source: 'live2d', toggleable: true },
  { service: 'luckyToolPersona', source: 'builtin', toggleable: true },
  { service: 'luckyMemoryTools', source: 'builtin', toggleable: false },
]

interface DeclaredTool {
  name: string
  description: string
  source: 'builtin' | 'live2d'
  toggleable: boolean
}

/** Every lucky-owned tool, for the console's grouping and for the rows the
 *  store has switched off. Empty until the host is ready. */
async function declaredTools(): Promise<DeclaredTool[]> {
  if (!isAgentRuntimeReady()) return []
  try {
    const ctx = (await getAgentContext()) as unknown as { get(name: string): ToolDeclarationsFace | undefined }
    const declared: DeclaredTool[] = []
    for (const { service, source, toggleable } of DECLARATION_SERVICES) {
      for (const t of ctx.get(service)?.list() ?? []) declared.push({ ...t, source, toggleable })
    }
    return declared
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'tool declarations unavailable')
    return []
  }
}

/** The model-facing tool set, read live off the dsh host's root registry.
 *  Empty until the host is ready — awaiting an unbooting context would stall
 *  the route. */
async function liveTools(): Promise<Array<{ name: string; description: string }>> {
  if (!isAgentRuntimeReady()) return []
  try {
    const ctx = await getAgentContext()
    return ctx.tools.getAll().map(t => ({ name: t.name, description: t.description }))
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
    const declared = await declaredTools()
    const declaredByName = new Map(declared.map(t => [t.name, t]))
    // A serverName may itself contain `__`, so attribute by the manager's own
    // name list instead of re-parsing the tool name.
    const mcpServers = await agentMcpServerNames()
    const list = (await liveTools()).flatMap((t) => {
      const mcpServer = mcpServers.find(n => t.name.startsWith(`mcp__${n}__`))
      const declaredRow = declaredByName.get(t.name)
      // The console lists lucky's own tools only. MCP tools follow from the
      // servers configured through lucky's MCP page; everything else in the
      // engine registry (read/write/bash, todo, team tasks, subagents, jobs…)
      // is the agent layer's and stays out of this list.
      if (!mcpServer && !declaredRow) return []
      const source: 'builtin' | 'mcp' | 'live2d' = mcpServer ? 'mcp' : declaredRow ? declaredRow.source : 'builtin'
      return [{
        name: t.name,
        description: t.description,
        enabled: state.enabled[t.name] ?? true,
        source,
        toggleable: mcpServer ? false : declaredRow ? declaredRow.toggleable : false,
        ...(mcpServer ? { mcpServer } : {}),
      }]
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
        toggleable: t.toggleable,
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
    for (const { service } of DECLARATION_SERVICES) await ctx.get(service)?.sync()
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
