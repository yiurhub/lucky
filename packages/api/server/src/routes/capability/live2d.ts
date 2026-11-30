/** Live2D model HTTP routes. One resolver for both hosts: the backend owns the
 *  on-disk model tree under ~/.lucky/live2d/, so the persona modal lists it,
 *  the stage loads its manifest and every asset beside it, and the action panel
 *  reads its motion/expression vocabulary — wherever the client runs. */

import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Hono } from 'hono'
import { z } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { cachedJsonString } from '@lucky/bootstrap/cache.js'
import { dispatch } from '@lucky/events'
import { errorMessage } from '@lucky/util-core/errors.js'
import { getLuckyDir } from '@lucky/home-paths'
import { listModels, modelResources, readModelFile, resolveModel } from '@lucky/live2d/models.js'

const LIVE2D_DIR = join(getLuckyDir(), 'live2d')

const app = new Hono()

/** Extension to content type for the model tree: a Cubism model is manifests
 *  and textures, everything else is binary. */
const MIME: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.moc3': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
}

app.get('/models', async (c) => {
  // Keyed off the live2d dir mtime — adding/removing a model dir bumps it, so
  // the cache invalidates exactly when the list could change.
  const body = await cachedJsonString('live2d:models', [LIVE2D_DIR], async () => ({
    models: await listModels(),
  }))
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

/** A model named by `?id=`, resolved to a URL the stage can load plus the
 *  vocabulary its action panel and flyout read. The id is a directory name or
 *  a path under the model root — what persona.live2d_model stores, and what the
 *  persona editor passes for an unsaved preview. In the query, not the path:
 *  an id may itself contain slashes. */
app.get('/model', async (c) => {
  const id = c.req.query('id') ?? ''
  const manifest = await resolveModel(id)
  if (manifest === null) return c.json({ error: 'model not found' }, 404)
  const file = `/api/v1/live2d/files/${id}/${manifest}`
  // The stage only needs the URL; the persona/action panels ask for the
  // vocabulary. Skipping the manifest/DisplayInfo parse on the stage path
  // removes one read + resolve from the first paint.
  if (c.req.query('resources') === '0') return c.json({ url: file })
  return c.json({ url: file, resources: await modelResources(id) })
})

/** One file out of a model directory — the manifest, its textures, motions and
 *  expressions. Path-shaped, not query-shaped: a Cubism manifest names its
 *  textures and motions relative to itself, so the loader resolves them against
 *  this URL's directory and the layout has to be the real one.
 *
 *  The model id may itself contain slashes, so the longest prefix that resolves
 *  as a model names it and the remainder is the file inside. */
app.get('/files/*', async (c) => {
  const rest = decodeURIComponent(c.req.path.slice(c.req.path.indexOf('/files/') + '/files/'.length))
  const parts = rest.split('/')
  for (let i = parts.length - 1; i > 0; i--) {
    const id = parts.slice(0, i).join('/')
    if ((await resolveModel(id)) === null) continue
    const path = parts.slice(i).join('/')
    const body = await readModelFile(id, path)
    if (body === null) return c.notFound()
    return c.body(new Uint8Array(body), 200, {
      'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
      // Model files are content-addressed by their directory path and do not
      // change while a stage is loading; let the renderer cache them across
      // reopens instead of refetching textures and motions every mount.
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
  }
  return c.notFound()
})

/** dsh's own user-global instructions file — `$DSH_HOME/AGENTS.md`, the fixed
 *  path `@deepseek-ai/dsh-agent-instructions` reads and renders into every
 *  session's context. The console panel is an editor over it; dsh owns the
 *  loading, the budget and the injection, so lucky contributes no prompt
 *  mechanism of its own. */
const INSTRUCTIONS_FILE = dshHomePath('AGENTS.md')

app.get('/prompt', async (c) => {
  try {
    return c.json({ prompt: await readFile(INSTRUCTIONS_FILE, 'utf-8') })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return c.json({ prompt: '' })
    return c.json({ error: `提示词不可读：${errorMessage(e)}` }, 500)
  }
})

/** Body: `{prompt}` — same file dsh loads; written atomically so a reader sees
 *  either the old or the new text. Empty clears it (dsh then renders none). */
app.put('/prompt', async (c) => {
  const parsed = z.object({ prompt: z.string() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  try {
    await writeFileAtomic(INSTRUCTIONS_FILE, parsed.data.prompt, { mode: 0o644 })
  } catch (e) {
    return c.json({ error: `提示词未保存：${errorMessage(e)}` }, 500)
  }
  return c.json({ ok: true, prompt: parsed.data.prompt })
})

/** Renderer → backend → every connected window. The pet executes the motion
 *  or expression; the flyout only publishes intent, so this is a bus event
 *  rather than a shell-to-shell relay. */
const DispatchSchema = z.object({
  kind: z.enum(['motion', 'expression']),
  name: z.string().max(128),
  index: z.number().int().nonnegative().optional(),
  file: z.string().max(256).optional(),
  mode: z.enum(['replace', 'stack']).optional(),
})

app.post('/dispatch', async (c) => {
  const parsed = DispatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  dispatch('live2d:dispatch', parsed.data)
  return c.json({ ok: true })
})

export default app
