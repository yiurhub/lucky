/** Persona HTTP routes — list / create / update / remove. Wraps the persona
 *  service over HTTP so the lucky-live2d renderer flows through the same
 *  backend layer as cron, skills, and MCP (and benefits from validation +
 *  logging/audit middleware). Inbound payload matches a Partial<Persona>;
 *  only mutable fields are accepted, and writePersona rebuilds the on-disk
 *  shape so renderer-supplied extras never leak into persona.json. */

import { access, rm, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { Hono } from 'hono'
import { z } from 'zod'
import * as persona from '@lucky/persona'
import { cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import { getLuckyDir } from '@lucky/home-paths'
import logger from '@lucky/util-core/logger.js'

const log = logger('personas-route')

const PERSONAS_DIR = join(getLuckyDir(), 'characters')
const CONFIG_FILE = join(getLuckyDir(), 'config.json')

const app = new Hono()

app.get('/', async (c) => {
  const body = await cachedJsonString('personas:list', [PERSONAS_DIR, CONFIG_FILE], async () => {
    const personas = await persona.listPersonas()
    // `hasAvatar` rides the row so a client can point an <img> at the avatar
    // route without probing it — and can keep its own placeholder when there
    // is none. Writing the PNG bumps the persona dir's mtime, so the cache
    // above invalidates with it.
    return {
      personas: await Promise.all(
        personas.map(async p => ({
          ...p,
          hasAvatar: await access(join(PERSONAS_DIR, p.id, 'avatar.png')).then(
            () => true,
            () => false,
          ),
        })),
      ),
    }
  })
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

// The persona schema has a strict live2d_config shape; the renderer only
// sends mutable fields, so live2d_config isn't validated here — writePersona
// merges onto the existing record and the strict shape is preserved by the
// service layer. `character` is optional — the character card renders it
// only when non-empty, and a required field caused misleading 400s on
// the renderer's "leave blank" path.
const ClickActionSchema = z.object({
  expressions: z.array(z.string()).optional(),
  params: z.array(z.string()).optional(),
  value: z.number().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})

const Live2DConfigSchema = z
  .object({
    expressions: z.union([z.array(z.string()), z.record(z.string(), z.array(z.string()))]).optional(),
    idleMotionGroups: z.array(z.string()).optional(),
    clickActions: z.record(z.string(), ClickActionSchema).optional(),
    idleTriggerMs: z.number().int().positive().optional(),
    lipSyncParam: z.string().optional(),
  })
  .optional()

const CreateSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'id must be kebab-case'),
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  ttsEngine: z.string().optional(),
  ttsVoice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
  live2d_model: z.string().optional(),
  live2d_config: Live2DConfigSchema,
  avatar: z.string().optional(),
})

const UpdateSchema = z.object({
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  ttsEngine: z.string().optional(),
  ttsVoice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
  live2d_model: z.string().optional(),
  live2d_config: Live2DConfigSchema,
  avatar: z.string().optional(),
})

app.post('/', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = CreateSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const data = parsed.data
  if (await persona.getPersona(data.id)) return c.json({ error: `persona already exists: ${data.id}` }, 409)
  const existing = await persona.getPersona(data.id)
  await persona.writePersona({ ...(existing ?? {}), ...data, id: data.id } as Parameters<
    typeof persona.writePersona
  >[0])
  invalidate('personas:list')
  log.info({ id: data.id }, 'persona created')
  return c.json({ ok: true, id: data.id, persona: await persona.getPersona(data.id) }, 201)
})

app.put('/:id', async (c) => {
  const id = c.req.param('id')
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: 'Invalid id' }, 400)
  const existing = await persona.getPersona(id)
  if (!existing) return c.json({ error: 'Persona not found' }, 404)
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = UpdateSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const data = parsed.data
  await persona.writePersona({ ...existing, ...data, id } as Parameters<typeof persona.writePersona>[0])
  invalidate('personas:list')
  log.info({ id }, 'persona updated')
  return c.json({ ok: true, id, persona: await persona.getPersona(id) })
})

/** Save the persona's avatar image — a PNG data URL from the renderer's
 *  Live2D head close-up. Decodes, writes characters/<id>/avatar.png, and
 *  patches persona.json's `avatar` field so the list route carries it. */
app.put('/:id/avatar', async (c) => {
  const id = c.req.param('id')
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: 'Invalid id' }, 400)
  const existing = await persona.getPersona(id)
  if (!existing) return c.json({ error: 'Persona not found' }, 404)
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const dataUrl =
    typeof (raw as { dataUrl?: unknown }).dataUrl === 'string' ? (raw as { dataUrl: string }).dataUrl : ''
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!m) return c.json({ error: 'dataUrl must be a base64 PNG' }, 400)
  const dir = join(PERSONAS_DIR, id)
  await writeFile(join(dir, 'avatar.png'), Buffer.from(m[1], 'base64'))
  await persona.writePersona({ ...existing, id, avatar: 'avatar.png' })
  invalidate('personas:list')
  log.info({ id }, 'persona avatar saved')
  return c.json({ ok: true, id, persona: await persona.getPersona(id) })
})

/** Serve the persona's avatar image (PNG). */
app.get('/:id/avatar', async (c) => {
  const id = c.req.param('id')
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: 'Invalid id' }, 400)
  try {
    const buf = await readFile(join(PERSONAS_DIR, id, 'avatar.png'))
    return c.body(buf, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' })
  } catch {
    return c.body(null, 404)
  }
})

app.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: 'Invalid id' }, 400)
  if (!(await persona.getPersona(id))) return c.json({ error: 'Persona not found' }, 404)
  const dir = join(getLuckyDir(), 'characters', id)
  await rm(dir, { recursive: true, force: true })
  invalidate('personas:list')
  log.info({ id }, 'persona removed')
  return c.json({ ok: true })
})

export default app
