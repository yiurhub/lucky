// Tools — list / toggle.
//
// The console lists the same two families the skills page merges:
//   - lucky's own tools (the rows the tools plugin publishes through the agent
//     tree's `toolCatalog` service: persona, Live2D, memory), toggleable;
//   - the connected agent's own registry — dsh builtins, todo, team tasks,
//     subagents, jobs, web… — as read-only `agent` rows, with the MCP tools
//     of servers configured through lucky's MCP page (`mcp__<server>__<tool>`)
//     attributed to their server.
//
// Toggle goes through the catalog service while the agent tree is up: it
// persists ~/.lucky/tools.json and re-syncs every mounted registration, which
// is the only thing the switch reaches. With the tree down the route still
// persists the setting — there is no registration to re-sync until the next
// boot.

import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AgentToolCatalogService } from '@lucky/agent-contract'
import { errorMessage } from '@lucky/util-core/errors.js'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { agentMcpServerNames } from '@lucky/mcp/index.js'
import { getLuckyDir } from '@lucky/home-paths'
import { dispatch, EVENTS } from '@lucky/events'
import { cachedJson, cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('tools-route')

const TOOLS_FILE = join(getLuckyDir(), 'tools.json')

/** The agent tree's tool catalog; undefined while the host is down or the
 *  engine declares no catalog. */
async function toolCatalog(): Promise<AgentToolCatalogService | undefined> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    return (await getAgentContext()).toolCatalog
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'tool catalog unavailable')
    return undefined
  }
}

/** The model-facing tool set, read live off the agent's root registry. Empty
 *  until the host is ready — awaiting an unbooting context would stall the
 *  route. */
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

interface ConsoleToolRow {
  name: string
  description: string
  enabled: boolean
  source: string
  toggleable: boolean
  mcpServer?: string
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

// Serialise writes so concurrent toggles don't interleave on the file
// (Windows file locking rejects overlapping writes). The catalog owns the
// normal path; this is the host-down fallback, kept in the same format.
let saveQueue: Promise<void> = Promise.resolve()
function saveState(name: string, enabled: boolean): Promise<void> {
  const next = saveQueue.then(async () => {
    let state: ToolState = { enabled: {} }
    try {
      state = JSON.parse(await readFile(TOOLS_FILE, 'utf-8')) as ToolState
    } catch {
      // A missing/unreadable file is the empty state.
    }
    state.enabled[name] = enabled
    await mkdir(getLuckyDir(), { recursive: true })
    await writeFile(TOOLS_FILE, JSON.stringify(state, null, 2))
  })
  saveQueue = next.catch(() => undefined)
  return next
}

const app = new Hono()

app.get('/', async (c) => {
  // Pre-serialise so cache hits skip both the file read and JSON.stringify.
  const body = await cachedJsonString('tools:list', [TOOLS_FILE], async () => {
    const state = await loadState()
    const catalog = await toolCatalog()
    const declared = catalog ? await catalog.list() : []
    const declaredByName = new Map(declared.map(t => [t.name, t]))
    // A serverName may itself contain `__`, so attribute by the manager's own
    // name list instead of re-parsing the tool name.
    const mcpServers = await agentMcpServerNames()
    const list: ConsoleToolRow[] = []
    const listed = new Set<string>()
    for (const t of await liveTools()) {
      const mcpServer = mcpServers.find(n => t.name.startsWith(`mcp__${n}__`))
      const declaredRow = declaredByName.get(t.name)
      listed.add(t.name)
      if (mcpServer) {
        list.push({
          name: t.name,
          description: t.description,
          enabled: state.enabled[t.name] ?? true,
          source: 'mcp',
          toggleable: false,
          mcpServer,
        })
      } else if (declaredRow) {
        list.push({
          name: t.name,
          description: t.description,
          enabled: state.enabled[t.name] ?? true,
          source: declaredRow.source,
          toggleable: declaredRow.toggleable,
        })
      } else {
        // The connected agent's own registry (dsh builtins, todo, team tasks,
        // subagents, jobs…): read-only, the same native rows the skills page
        // lists beside lucky's own store.
        list.push({
          name: t.name,
          description: t.description,
          enabled: true,
          source: 'agent',
          toggleable: false,
        })
      }
    }
    // A tool the store turned off is not registered, so the registry list above
    // does not contain it — append it from the catalog, or the console could
    // never show it back to be re-enabled.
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

app.post('/toggle', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = ToggleSchema.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  const catalog = await toolCatalog()
  if (catalog) {
    await catalog.setEnabled(parsed.data.name, parsed.data.enabled)
  } else {
    // Host down: the setting is still the console's — persist it in the same
    // format; there is no registration to re-sync until the next boot.
    await saveState(parsed.data.name, parsed.data.enabled)
  }
  invalidate('tools:state')
  invalidate('tools:list')
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, 'tool toggled')
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled })
  return c.json({ ok: true })
})

export default app
