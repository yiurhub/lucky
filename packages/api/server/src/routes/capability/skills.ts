import { errorMessage } from '@lucky/util-core/errors.js'
// Skills — list / install / uninstall / search.
//
// The connected agent owns the skill catalog and the skill store: dsh's skill
// registry reads the roots lucky registers (`~/.lucky/skills` and the tree's
// `.agents/skills`), and the agent adapter publishes it as `ctx.skillStore`.
// This route is only the console's bridge onto that seam. Hub search, preview,
// the source adapters and the authoritative install quarantine stay in
// `@lucky/skill` because they are lucky's registry surface, not a skill runtime.

import { Hono } from 'hono'
import { z } from 'zod'
import type { AgentSkillDefinition, AgentSkillRow, AgentSkillStoreService } from '@lucky/agent-contract'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import * as skill from '@lucky/skill'
import { parseSkillFrontmatter } from '@lucky/skill/frontmatter.js'
import type { SkillBundle } from '@lucky/skill/sources/types.js'
import * as registry from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'
import { dispatch, EVENTS } from '@lucky/events'

const log = logger('skills-route')

const app = new Hono()

/** The engine's skill seam; there is no lucky-side skill store to fall back to. */
async function requireSkillStore(): Promise<AgentSkillStoreService> {
  if (!isAgentRuntimeReady()) throw new Error('agent runtime not ready')
  const svc = (await getAgentContext()).skillStore
  if (!svc) throw new Error('agent runtime has no skill store')
  return svc
}

/** One panel row. A managed row serializes its parsed body and mirrors its
 *  frontmatter switch as the invocation policy; a native row keeps the
 *  registry's own policy and no body. */
function apiRow(row: AgentSkillRow): Record<string, unknown> {
  return {
    ...row,
    origin: row.managed ? 'user' : (row.origin ?? row.source),
    properties: { name: row.name, description: row.description },
    body: row.managed ? (row.body ?? '') : '',
    ...(row.managed
      ? {
        invocation: { modelInvocable: row.enabled, userInvocable: row.enabled },
        provider: 'lucky',
        managed: true,
      }
      : {}),
  }
}

/** One detail record — the row plus the body the detail view shows. */
function apiDetail(def: AgentSkillDefinition): Record<string, unknown> {
  const { content, ...row } = def
  const properties = { name: row.name, description: row.description }
  if (row.managed) {
    // The local store carries no separate invocation policy or list body;
    // the panel's detail view never had either, so it keeps its pre-seam shape.
    const { invocation: _invocation, body: _body, ...rest } = row
    return { ...rest, origin: 'user', properties, body: content, provider: 'lucky', managed: true }
  }
  return { ...row, origin: row.origin ?? row.source, properties, body: content }
}

app.get('/', async (c) => {
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  return c.json({ skills: (await svc.list()).map(apiRow) })
})

/** Local search across the merged catalog. The hub has its own /search
 *  endpoint; this one answers from the store so the UI can render "已安装"
 *  results even when the hub is unreachable, or before the user has any
 *  network roundtrip. Min length 1 — the store is bounded (a few dozen at
 *  most) so a single character is enough to disambiguate. */
const LocalSearchSchema = z.object({
  q: z.string().min(1).max(100),
})

app.get('/local-search', async (c) => {
  const parsed = LocalSearchSchema.safeParse({ q: c.req.query('q') ?? '' })
  if (!parsed.success) return c.json({ results: [] })
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  const k = parsed.data.q.toLowerCase()
  const rows = (await svc.list()).filter(
    s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k),
  )
  return c.json({ results: rows })
})

/** Remote search against the skills.sh hub. The renderer's
 *  Skills tab debounces user input and calls this so the user
 *  can browse + install from the hub without leaving the
 *  settings window. Empty / short queries are rejected by the
 *  hub itself; we surface the failure as a 200 with an empty
 *  list rather than a 4xx so the UI can render a clean "no
 *  results" state without an error banner. */
const SearchSchema = z.object({
  q: z.string().min(1).max(100),
})

app.get('/search', async (c) => {
  const parsed = SearchSchema.safeParse({ q: c.req.query('q') ?? '' })
  if (!parsed.success) return c.json({ results: [] })
  // Aggregated search across every enabled skills.sh-compatible source.
  // Each hit carries `registryId` so install knows which hub to resolve from.
  const { results, errors } = await registry.search('skill', parsed.data.q)
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined })
})

/** Effective skill sources (built-ins + custom), for the manage-sources UI. */
app.get('/sources', async (c) => {
  return c.json({ sources: await registry.effectiveSources('skill') })
})

// ── Pre-install preview ────────────────────────────────────────────
// Registered ahead of GET /:name — Hono matches routes in registration
// order, so this must come first or "preview" would resolve as a name.
const PREVIEW_MAX_BYTES = 64 * 1024
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tar|7z|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp3|mp4|wav|ogg|webm)$/i

// Binary sniff — a NUL byte in the contents means non-text.
const NUL = String.fromCharCode(0)

/** Text files ride their contents up to the size cap; oversized or binary
 *  entries carry the path alone so the payload stays renderable. */
function previewFile(f: { path: string; contents: string }): { path: string; contents?: string } {
  if (BINARY_EXT.test(f.path) || f.contents.includes(NUL) || f.contents.length > PREVIEW_MAX_BYTES) {
    return { path: f.path }
  }
  return f
}

/** Pre-install preview of a hub skill — the source adapter resolves the id
 *  without writing to disk; SKILL.md is split into frontmatter + body the
 *  same way the installed-detail view does. */
const PreviewSchema = z.object({
  id: z.string().min(1),
  registryId: z.string().optional(),
})

app.get('/preview', async (c) => {
  const parsed = PreviewSchema.safeParse({
    id: c.req.query('id') ?? '',
    registryId: c.req.query('registryId') || undefined,
  })
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const { id, registryId } = parsed.data
  const sources = await registry.effectiveSources('skill')
  const src =
    (registryId ? sources.find(s => s.id === registryId) : undefined) ??
    sources.find(s => s.id === 'skills.sh') ??
    sources.at(0)
  if (!src) return c.json({ error: 'No skill source available' }, 404)
  let bundle: SkillBundle
  try {
    const adapter = await registry.resolveSkillAdapter(src)
    bundle = await adapter.fetch(id, src)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
  if (bundle.files.length === 0) return c.json({ error: `No files found for "${id}"` }, 404)

  const skillMd = bundle.files.find(f => /(^|\/)skill\.md$/i.test(f.path))
  let frontmatter: Record<string, unknown> = {}
  let body = ''
  if (skillMd) {
    // dsh's own frontmatter split (the provider's `parseSkillFile` rule). A
    // file without parseable frontmatter hands back its raw text.
    const parsed2 = parseSkillFrontmatter(skillMd.contents)
    frontmatter = parsed2.data ?? {}
    body = parsed2.data ? parsed2.body : skillMd.contents
  }
  return c.json({
    preview: {
      kind: 'skill',
      id,
      registryId: src.id,
      source: bundle.source,
      files: bundle.files.map(previewFile),
      frontmatter,
      body,
    },
  })
})

const InstallSchema = z.object({
  /** Either a hub skill id (`owner/repo/slug`) for a single install,
   *  or a source repo (`owner/repo`) to bulk-install every skill under it.
   *  The shape decides which service function runs — keeps the frontend
   *  ignorant of how the hub models packages. */
  source: z.string().min(1),
  /** Which source to install from (defaults to the configured skills.sh hub).
   *  Carried through from the search hit that originated the install. */
  registryId: z.string().optional(),
})

/** Resolve one hub id and write it through the agent layer's skill store;
 *  `@lucky/skill` owns the fetch and the quarantine. */
function installOne(
  svc: AgentSkillStoreService,
  hubId: string,
  registryId?: string,
): Promise<skill.InstallResult> {
  return skill.install(hubId, registryId, svc)
}

/** Run an install (single or source) while emitting one progress event
 *  per skill so a frontend subscribed to `skill:install:progress` can
 *  show a spinner / progress bar / per-row status. The final HTTP
 *  response still carries the full result list — the events are an
 *  enhancement for UX, not a replacement for the response. */
async function runInstallWithProgress(
  svc: AgentSkillStoreService,
  source: string,
  registryId?: string,
) {
  const parts = source.split('/').filter(Boolean)
  // Resolve to the canonical install list up front so we know what
  // "done" looks like before we start, then map each completion back
  // to its target id.
  let targets: Array<{ id: string; promise: Promise<skill.InstallResult> }>
  if (parts.length === 3) {
    targets = [{ id: source, promise: installOne(svc, source, registryId) }]
  } else if (parts.length === 2) {
    // Bulk install — discover via unified search across all sources
    const { results } = await registry.search('skill', source)
    const seen = new Set<string>()
    targets = []
    for (const h of results) {
      if (!h.id.startsWith(`${source}/`) || seen.has(h.id)) continue
      seen.add(h.id)
      targets.push({ id: h.id, promise: installOne(svc, h.id, h.registryId) })
    }
  } else {
    targets = []
  }

  if (targets.length === 0) {
    return [
      {
        ok: false,
        error:
          `Could not resolve "${source}" to any hub skill. ` +
          'Pass a hub id (owner/repo/slug) or a source repo (owner/repo).',
      },
    ]
  }

  return Promise.all(
    targets.map(async ({ id, promise }) => {
      dispatch(EVENTS.SKILL_INSTALL_PROGRESS, { id, status: 'started' })
      const result = await promise
      dispatch(
        EVENTS.SKILL_INSTALL_PROGRESS,
        result.ok ? { id, status: 'done', name: result.name } : { id, status: 'failed', error: result.error },
      )
      return result
    }),
  )
}

app.post('/install', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = InstallSchema.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  const results = await runInstallWithProgress(svc, parsed.data.source, parsed.data.registryId)
  log.info(
    { source: parsed.data.source, registryId: parsed.data.registryId, count: results.length },
    'skill install attempted',
  )
  return c.json({ results })
})

app.delete('/:name', async (c) => {
  const name = c.req.param('name')
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  const row = await svc.get(name)
  if (!row) return c.json({ error: 'Not found' }, 404)
  if (!row.managed) {
    return c.json({ error: 'dsh-native skill — managed outside the lucky skills dir (read-only)' }, 400)
  }
  try {
    await svc.remove(name)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 400)
  }
  return c.json({ ok: true })
})

/** Detail view of one installed skill. The settings panel opens this
 *  on "view details" so the user can read the SKILL.md body, see the
 *  parsed frontmatter, and check install metadata without leaving the
 *  app. */
app.get('/:name', async (c) => {
  const name = c.req.param('name')
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  const row = await svc.get(name)
  if (!row) return c.json({ error: 'Not found' }, 404)
  return c.json({ skill: apiDetail(row) })
})

const ToggleSchema = z.object({
  enabled: z.boolean(),
})

app.post('/:name/toggle', async (c) => {
  const name = c.req.param('name')
  let svc: AgentSkillStoreService
  try {
    svc = await requireSkillStore()
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 503)
  }
  const row = await svc.get(name)
  if (!row) return c.json({ error: 'Not found' }, 404)
  if (!row.managed) {
    return c.json({ error: 'dsh-native skill — managed outside the lucky skills dir (read-only)' }, 400)
  }
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = ToggleSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  await svc.setEnabled(name, parsed.data.enabled)
  log.info({ name, enabled: parsed.data.enabled }, 'skill toggled')
  dispatch(EVENTS.SKILL_ENABLED_CHANGED, { name, enabled: parsed.data.enabled })
  return c.json({ ok: true })
})

export default app
