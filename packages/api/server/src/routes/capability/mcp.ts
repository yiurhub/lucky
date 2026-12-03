// MCP Servers — list / add / edit / remove / test / toggle / auth.
//
// The connected agent owns MCP end to end: its manager row mounts the
// servers, registers tools on ctx.tools as `mcp__<server>__<tool>`, persists
// entries in its own profile configuration and runs OAuth. This route is only
// the console's read/write bridge onto that layer (`AgentMcpService`); lucky
// keeps no server store, no connection and no token file of its own.
// Registry search/preview stay here because they are lucky's hub surface, not
// an MCP runtime.

import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  addAgentMcpServer,
  listAgentMcpServers,
  probeAgentMcpServer,
  removeAgentMcpServer,
  restartAgentMcpServers,
  setAgentMcpServerEnabled,
  startAgentMcpAuthorization,
  updateAgentMcpServer,
} from '@lucky/mcp/index.js'
import * as registry from '@lucky/registry'
import { dispatch, EVENTS } from '@lucky/events'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('mcp-route')

const app = new Hono()

app.get('/', async (c) => {
  return c.json({ servers: await listAgentMcpServers() })
})

app.get('/refresh', async (c) => {
  // Rebuild every server from its current entry (fresh reconnect budget).
  await restartAgentMcpServers()
  return c.json({ servers: await listAgentMcpServers() })
})

/** Search enabled MCP registries (official registry + any custom). Each hit
 *  carries a resolved `spec` (remote url or stdio command) so the frontend can
 *  install it with one tap via POST / (add). First search against the official
 *  registry fetches a bounded page set and caches it for the process. */
app.get('/search', async (c) => {
  const q = c.req.query('q') ?? ''
  if (q.trim().length < 2) return c.json({ results: [] })
  const { results, errors } = await registry.search('mcp', q)
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined })
})

/** Effective MCP sources, for display + the manage-sources UI. */
app.get('/sources', async (c) => {
  return c.json({ sources: await registry.effectiveSources('mcp') })
})

/** Pre-install preview of one MCP server — built-in catalog rows resolve
 *  locally, everything else fetches the official-registry entry through the
 *  resolved source. No writes; install still goes through POST /. */
const McpPreviewSchema = z.object({
  id: z.string().min(1),
  registryId: z.string().optional(),
})

app.get('/preview', async (c) => {
  const parsed = McpPreviewSchema.safeParse({
    id: c.req.query('id') ?? '',
    registryId: c.req.query('registryId') || undefined,
  })
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const { id, registryId } = parsed.data
  const catalogHit = registry.mcpCatalogDetail(id)
  // Explicit mcp-catalog registryId pins the catalog path; without one, a
  // catalog id match wins so built-in entries work source-less.
  if (registryId ? registryId === 'mcp-catalog' : !!catalogHit) {
    if (!catalogHit) return c.json({ error: 'Not found' }, 404)
    return c.json({ preview: { kind: 'mcp', id, registryId: 'mcp-catalog', ...catalogHit } })
  }
  const sources = await registry.effectiveSources('mcp')
  const src =
    (registryId ? sources.find(s => s.id === registryId) : undefined) ??
    sources.find(s => s.id === 'mcp-official') ??
    sources.at(0)
  if (!src) return c.json({ error: 'No MCP source available' }, 404)
  try {
    const detail = await registry.mcpOfficialDetail(src, id)
    return c.json({ preview: { kind: 'mcp', id, registryId: src.id, ...detail } })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

// Add accepts either transport: a stdio server (command + args + env) or a
// remote one (url + headers / OAuth). This is what the registry-search
// one-tap install targets.
const NameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, 'server 名称只能是 1-32 位字母、数字、_ 或 -')
const StdioAddSchema = z.object({
  name: NameSchema,
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).optional(),
})
const HttpAddSchema = z.object({
  name: NameSchema,
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
  auth: z.enum(['oauth']).optional(),
})
const AddSchema = z.union([StdioAddSchema, HttpAddSchema])

function writeError(c: Context, e: unknown): Response {
  const message = errorMessage(e)
  const status = /already exists/.test(message) ? 409 : /not found/.test(message) ? 404 : 502
  return c.json({ error: message }, status)
}

app.post('/', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = AddSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  try {
    const r = await addAgentMcpServer(parsed.data)
    log.info({ name: parsed.data.name }, 'mcp added')
    return c.json({
      ok: true,
      id: parsed.data.name,
      status: r.status,
      toolCount: r.toolCount,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsAuth ? { needsAuth: true } : {}),
    })
  } catch (e) {
    return writeError(c, e)
  }
})

app.delete('/:id', async (c) => {
  try {
    await removeAgentMcpServer(c.req.param('id'))
    log.info({ id: c.req.param('id') }, 'mcp removed')
    return c.json({ ok: true })
  } catch (e) {
    return writeError(c, e)
  }
})

/** Edit an existing server (rename allowed). The agent layer replaces the
 *  entry; the console's single-handshake verify/rollback runs in @lucky/mcp. */
const UpdateSchema = z.union([StdioAddSchema, HttpAddSchema])
app.put('/:id', async (c) => {
  const id = c.req.param('id')
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = UpdateSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  try {
    const r = await updateAgentMcpServer(id, parsed.data)
    log.info({ name: parsed.data.name }, 'mcp updated')
    return c.json({
      ok: true,
      id: parsed.data.name,
      status: r.status,
      toolCount: r.toolCount,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsAuth ? { needsAuth: true } : {}),
    })
  } catch (e) {
    return writeError(c, e)
  }
})

// Probe one configured server through the agent layer. A fetch-layer failure
// (status 0) is this app not reaching its own backend — a different story from
// the probe's verdict about the MCP endpoint.
app.post('/:id/test', async (c) => {
  const r = await probeAgentMcpServer(c.req.param('id'))
  return c.json(r, r.ok ? 200 : 502)
})

const McpToggleSchema = z.object({
  enabled: z.boolean(),
})

app.post('/:id/toggle', async (c) => {
  const id = c.req.param('id')
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = McpToggleSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  try {
    await setAgentMcpServerEnabled(id, parsed.data.enabled)
  } catch (e) {
    return writeError(c, e)
  }
  // Disabling drops the server's tools from the model and is one stray click
  // away on a card-sized target, so it logs at warn.
  if (parsed.data.enabled) log.info({ id }, 'mcp server enabled')
  else log.warn({ id }, 'mcp server disabled')
  dispatch(EVENTS.MCP_ENABLED_CHANGED, { id, enabled: parsed.data.enabled })
  return c.json({ ok: true })
})

// Start the agent layer's OAuth flow for one server. The browser callback is
// owned by the agent host; 202 means "attempt started" and the panel's next
// list paint shows the outcome (needsAuth clears, tools appear).
app.post('/:id/auth', async (c) => {
  try {
    const attempt = await startAgentMcpAuthorization(c.req.param('id'))
    log.info({ id: c.req.param('id'), phase: attempt.phase }, 'mcp auth started')
    return c.json({ ok: true, status: 'authorizing', ...attempt }, 202)
  } catch (e) {
    return writeError(c, e)
  }
})

export default app
