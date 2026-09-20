/** Live2D model HTTP routes. One resolver for both hosts: the backend owns the
 *  on-disk model tree under ~/.lucky/live2d/, so the persona modal lists it,
 *  the stage loads its manifest and every asset beside it, and the action panel
 *  reads its motion/expression vocabulary — wherever the client runs. */

import { extname, join } from 'node:path'
import { Hono } from 'hono'
import { z } from 'zod'
import type { SettingsProvider } from '@deepseek-ai/dsh-settings'
import { cachedJsonString } from '@lucky/bootstrap/cache.js'
import { getLuckyDir } from '@lucky/home-paths'
import { getDshContext, isDshHostReady } from '@lucky/dsh-core/host.js'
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
    })
  }
  return c.notFound()
})

/** The dsh settings namespace the `lucky-persona` plugin registers its prompt
 *  under — the text that plugin renders as the `lucky:persona-prompt` section. */
const PROMPT_NS = 'lucky-persona' as const

/** dsh's settings seam, or null while the host is down. Lucky keeps no copy of
 *  this value, so an unreachable seam must answer "unknown" rather than "empty
 *  prompt" — storing either would clobber what the owner set. */
async function dshSettings(): Promise<SettingsProvider | null> {
  if (!isDshHostReady()) return null
  try {
    return (await getDshContext()).get('settings') ?? null
  } catch {
    return null
  }
}

/** The prompt the pet's session runs under, resolved through dsh's own layers
 *  (schema defaults, then the user layer). */
app.get('/prompt', async (c) => {
  const settings = await dshSettings()
  if (!settings) return c.json({ error: 'dsh 未就绪，提示词暂不可读' }, 503)
  const section = settings.get(PROMPT_NS) as { prompt?: string } | undefined
  return c.json({ prompt: section?.prompt ?? '' })
})

/** Body: `{prompt}` — merged into the namespace's user layer, which dsh's file
 *  provider persists; the owning plugin renders it live. Empty clears it. */
app.put('/prompt', async (c) => {
  const parsed = z.object({ prompt: z.string() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const settings = await dshSettings()
  if (!settings) return c.json({ error: 'dsh 未就绪，提示词未保存' }, 503)
  await settings.update(PROMPT_NS, { prompt: parsed.data.prompt })
  return c.json({ ok: true, prompt: parsed.data.prompt })
})

export default app
