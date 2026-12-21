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
// stores the switch in the tools plugin row's own dsh profile settings and
// re-syncs every mounted registration, which is the only thing the switch
// reaches. lucky keeps no tools store of its own.

import { Hono } from 'hono'
import { z } from 'zod'
import type { AgentToolCatalogService } from '@lucky/agent-contract'
import { errorMessage } from '@lucky/util-core/errors.js'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { agentMcpServerNames } from '@lucky/mcp/index.js'
import { dispatch, EVENTS } from '@lucky/events'
import logger from '@lucky/util-core/logger.js'

const log = logger('tools-route')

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

const app = new Hono()

app.get('/', async (c) => {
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
        enabled: true,
        source: 'mcp',
        toggleable: false,
        mcpServer,
      })
    } else if (declaredRow) {
      list.push({
        name: t.name,
        description: t.description,
        enabled: declaredRow.enabled,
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
  // A tool the switch turned off is not registered, so the registry list above
  // does not contain it — append it from the catalog, or the console could
  // never show it back to be re-enabled.
  for (const t of declared) {
    if (listed.has(t.name)) continue
    list.push({
      name: t.name,
      description: t.description,
      enabled: t.enabled,
      source: t.source,
      toggleable: t.toggleable,
    })
  }
  const enabled = Object.fromEntries(list.filter(t => t.toggleable).map(t => [t.name, t.enabled]))
  return c.json({ tools: list, enabled })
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
  if (!catalog) return c.json({ error: 'agent tool catalog unavailable' }, 503)
  try {
    await catalog.setEnabled(parsed.data.name, parsed.data.enabled)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, 'tool toggled')
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled })
  return c.json({ ok: true })
})

export default app
