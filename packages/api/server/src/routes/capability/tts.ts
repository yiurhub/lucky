import { errorMessage } from '@lucky/util-core/errors.js'
import { join } from 'path'
import { Hono } from 'hono'
import { z } from 'zod'
import { ttsService } from '@lucky/tts'
import { pcmContentType, pcmStream } from '@lucky/tts/pcm.js'
import { engineForPersona } from '@lucky/tts/voice.js'
import { voiceFor, voicesAll, voicesFor, type Voice } from '@lucky/tts/voices.js'
import { getSessionPersona } from '@lucky/persona'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig, writeConfig, reloadConfig } from '@lucky/settings/store.js'
import {
  getEffectiveProviders,
  getEffectiveProvider,
  updateProvider,
  addProvider,
  providersVersion,
} from '@lucky/providers'
import { cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import { CreateEngineSchema, TTSRequestSchema, UpdateEngineSchema } from '../../schemas.js'

const app = new Hono()
const CONFIG_FILE = join(getLuckyDir(), 'config.json')
const ENGINES_KEY = 'tts:engines'
const VOICES_KEY = 'tts:voices'

/** Write one engine's voice into `defaults.tts.engineVoices`. An empty value
 *  drops the entry, so the engine falls back to the provider's first built-in
 *  rather than carrying a blank one. */
function writeEngineVoice(engineId: string, voice: string): void {
  const cfg = loadConfig()
  const { [engineId]: _dropped, ...rest } = cfg.defaults.tts.engineVoices ?? {}
  cfg.defaults.tts.engineVoices = voice ? { ...rest, [engineId]: voice } : rest
  writeConfig(cfg)
  reloadConfig()
}

/** Write one engine's preset — the request body template it posts to its
 *  provider. An absent or empty one drops the entry, so the engine goes back to
 *  the flat `{ text, voice, … }` body rather than keeping a stale template. */
function writeEnginePreset(engineId: string, preset: Record<string, unknown> | undefined): void {
  const cfg = loadConfig()
  const { [engineId]: _dropped, ...rest } = cfg.defaults.tts.enginePresets ?? {}
  const kept = preset && Object.keys(preset).length > 0 ? preset : undefined
  cfg.defaults.tts.enginePresets = kept ? { ...rest, [engineId]: kept } : rest
  writeConfig(cfg)
  reloadConfig()
}

/** Write one engine's streaming delivery — `""` clears it back to whole-file
 *  bytes and drops the format it declared, which says nothing on its own. An
 *  absent mode leaves the entry alone; `rate`/`channels` are written only while
 *  a mode names them. */
function writeEngineStream(
  engineId: string,
  mode: 'pcm' | 'transcode' | '',
  rate?: number,
  channels?: number,
): void {
  const cfg = loadConfig()
  const { [engineId]: _dropped, ...rest } = cfg.defaults.tts.engineStreams ?? {}
  const entry =
    mode === '' ? undefined : { mode, ...(rate === undefined ? {} : { rate }), ...(channels === undefined ? {} : { channels }) }
  cfg.defaults.tts.engineStreams = entry ? { ...rest, [engineId]: entry } : rest
  writeConfig(cfg)
  reloadConfig()
}

app.get('/engines', async (c) => {
  const body = await cachedJsonString(`${ENGINES_KEY}:${providersVersion()}`, [CONFIG_FILE], () => {
    const cfg = loadConfig()
    return {
      active: cfg.defaults.tts.primary,
      engines: ttsService.listEngines(),
      providers: Object.entries(getEffectiveProviders()).map(([id, p]) => ({ id, baseUrl: p.baseUrl })),
    }
  })
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

app.post('/engines', async (c) => {
  const parsed = CreateEngineSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const { providerId, modelId, displayName, url, voice, preset, stream, rate, channels, setActive } = parsed.data
  const { baseUrl, apiKey, api } = parsed.data
  const cfg = loadConfig()
  const store = getEffectiveProvider(providerId)
  // An unknown provider id is a provider the engine brings into being: the
  // create carries its address and protocol, and the engine is its first row.
  if (!store && !baseUrl) {
    return c.json({ error: `Provider "${providerId}" not found — pass baseUrl to create it` }, 404)
  }
  if (store?.models.some(m => m.id === modelId)) {
    return c.json({ error: `Model "${modelId}" already exists in provider "${providerId}"` }, 409)
  }
  try {
    addProvider(providerId, {
      baseUrl: store?.baseUrl ?? baseUrl,
      apiKey: store?.apiKey ?? apiKey ?? '',
      api: store?.api ?? api ?? 'openai_chat',
      ...(store?.displayName ? { displayName: store.displayName } : {}),
      ...(store?.icon ? { icon: store.icon } : {}),
      models: [...(store?.models ?? []), { id: modelId, name: displayName, input: ['tts'], url }],
    })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 409)
  }
  const engineId = `${providerId}/${modelId}`
  if (setActive || !cfg.defaults.tts.primary) {
    cfg.defaults.tts.primary = engineId
    writeConfig(cfg)
    reloadConfig()
  }
  if (voice) writeEngineVoice(engineId, voice)
  if (preset) writeEnginePreset(engineId, preset)
  if (stream) writeEngineStream(engineId, stream, rate, channels)
  ttsService.rebuild()
  invalidate(ENGINES_KEY)
  return c.json({ ok: true, engineId, active: cfg.defaults.tts.primary, engines: ttsService.listEngines() }, 201)
})

app.put('/engines/:providerId/:modelId', async (c) => {
  const providerId = c.req.param('providerId')
  const modelId = c.req.param('modelId')
  const parsed = UpdateEngineSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const provider = getEffectiveProvider(providerId)
  if (provider) {
    const idx = provider.models.findIndex(m => m.id === modelId)
    if (idx < 0) return c.json({ error: `Model "${modelId}" not found in provider "${providerId}"` }, 404)
    const modelPatch: { name: string; url?: string } = { name: parsed.data.displayName }
    if (parsed.data.url !== undefined) modelPatch.url = parsed.data.url
    const nextModel = { ...provider.models[idx], ...modelPatch }
    const updated = { ...provider, models: provider.models.map((m, i) => (i === idx ? nextModel : m)) }
    try {
      updateProvider(providerId, updated)
    } catch (e) {
      return c.json({ error: errorMessage(e) }, 409)
    }
  }
  // `voice: ""` is a real patch — it clears the engine's voice back to the
  // provider's first built-in. Only an absent field leaves it alone. The
  // streaming mode rides the config the way the voice does, so it reaches an
  // engine no provider row backs (`edge`) exactly like one that has a row.
  if (parsed.data.voice !== undefined || parsed.data.preset !== undefined || parsed.data.stream !== undefined) {
    // The engine's own id, not the path pair: the built-in engine is registered
    // as `edge`, which splits into the `edge`/`edge` pair its row reports.
    const row = ttsService.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
    if (row) {
      if (parsed.data.voice !== undefined) writeEngineVoice(row.id, parsed.data.voice)
      if (parsed.data.preset !== undefined) writeEnginePreset(row.id, parsed.data.preset)
      if (parsed.data.stream !== undefined) {
        writeEngineStream(row.id, parsed.data.stream, parsed.data.rate, parsed.data.channels)
      }
    }
  }
  ttsService.rebuild()
  let active = loadConfig().defaults.tts.primary
  if (parsed.data.setActive) {
    const engine = ttsService.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
    if (engine) {
      const cfg = loadConfig()
      cfg.defaults.tts.primary = engine.id
      writeConfig(cfg)
      reloadConfig()
      active = engine.id
    }
  }
  invalidate(ENGINES_KEY)
  const engine = ttsService.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
  return c.json({ ok: true, engine, engines: ttsService.listEngines(), active })
})

app.delete('/engines/:providerId/:modelId', (c) => {
  const providerId = c.req.param('providerId')
  const modelId = c.req.param('modelId')
  const provider = getEffectiveProvider(providerId)
  if (!provider) return c.json({ error: `Provider "${providerId}" not found` }, 404)
  if (!provider.models.some(m => m.id === modelId)) {
    return c.json({ error: `Model "${modelId}" not found in provider "${providerId}"` }, 404)
  }
  const engineId = `${providerId}/${modelId}`
  const cfg = loadConfig()
  const wasActive = cfg.defaults.tts.primary === engineId
  const updated = { ...provider, models: provider.models.filter(m => m.id !== modelId) }
  try {
    updateProvider(providerId, updated)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 409)
  }
  if (cfg.defaults.tts.engineVoices?.[engineId]) writeEngineVoice(engineId, '')
  if (cfg.defaults.tts.enginePresets?.[engineId]) writeEnginePreset(engineId, undefined)
  if (cfg.defaults.tts.engineStreams?.[engineId]) writeEngineStream(engineId, '')
  ttsService.rebuild()
  invalidate(ENGINES_KEY)
  if (wasActive) {
    cfg.defaults.tts.primary = ttsService.listEngines()[0]?.id ?? ''
    writeConfig(cfg)
    reloadConfig()
  }
  return c.json({ ok: true, active: cfg.defaults.tts.primary, engines: ttsService.listEngines() })
})

/** Write one provider's list into `defaults.tts.voices`. The written list is
 *  the RESOLVED one, so editing or removing a built-in shadows the built-in
 *  table from then on — the registry the picker shows is the one that sticks. */
function writeVoices(providerId: string, list: Voice[]): void {
  const cfg = loadConfig()
  cfg.defaults.tts.voices = { ...cfg.defaults.tts.voices, [providerId]: list }
  writeConfig(cfg)
  reloadConfig()
  invalidate(VOICES_KEY)
}

/** The voices each provider offers — the user's own list while they have one,
 *  the built-in table otherwise. No `providerId` answers them all at once, the
 *  shape the console's registry renders from. */
app.get('/voices', async (c) => {
  const providerId = c.req.query('providerId') ?? ''
  const body = await cachedJsonString(`${VOICES_KEY}:${providerId}`, [CONFIG_FILE], () =>
    providerId ? { providerId, voices: voicesFor(providerId) } : { voices: voicesAll() },
  )
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

const VoiceSchema = z.object({
  name: z.string().min(1).optional(),
  /** What the voice sounds like — the picker's secondary line. */
  description: z.string().optional(),
})
const AddVoiceSchema = z.object({
  providerId: z.string().min(1),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
})
app.post('/voices', async (c) => {
  const parsed = AddVoiceSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const { providerId, id, name, description } = parsed.data
  const list = voicesFor(providerId)
  if (list.some(v => v.id === id)) return c.json({ error: `Voice "${id}" already exists` }, 409)
  writeVoices(providerId, [...list, { id, name, ...(description ? { description } : {}) }])
  return c.json({ ok: true, providerId, voices: voicesFor(providerId) }, 201)
})

app.put('/voices/:providerId/:voiceId', async (c) => {
  const providerId = c.req.param('providerId')
  const voiceId = c.req.param('voiceId')
  const parsed = VoiceSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const list = voicesFor(providerId)
  const current = list.find(v => v.id === voiceId)
  if (!current) return c.json({ error: `Voice "${voiceId}" not found` }, 404)
  const name = parsed.data.name ?? current.name
  const description = parsed.data.description ?? current.description
  const next: Voice = { id: voiceId, name, ...(description ? { description } : {}) }
  writeVoices(providerId, list.map(v => (v.id === voiceId ? next : v)))
  return c.json({ ok: true, providerId, voices: voicesFor(providerId) })
})

app.delete('/voices/:providerId/:voiceId', (c) => {
  const providerId = c.req.param('providerId')
  const voiceId = c.req.param('voiceId')
  const list = voicesFor(providerId)
  if (!list.some(v => v.id === voiceId)) return c.json({ error: `Voice "${voiceId}" not found` }, 404)
  writeVoices(providerId, list.filter(v => v.id !== voiceId))
  return c.json({ ok: true, providerId, voices: voicesFor(providerId) })
})

app.post('/', async (c) => {
  const parsed = TTSRequestSchema.safeParse(await c.req.json())
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  // The character whose speech this is picks the engine and the voice; a
  // caller naming no session hears the global default. `sessionId` is ours —
  // the engine spreads the rest of the body straight to the provider, so it is
  // taken out here.
  const { sessionId, voice: namedVoice, ...request } = parsed.data
  const persona = sessionId ? await getSessionPersona(sessionId) : null
  const engineId = persona ? engineForPersona(persona) : loadConfig().defaults.tts.primary
  if (!engineId) return c.json({ error: 'No TTS engine is configured' }, 400)
  const voice = namedVoice || voiceFor(engineId, persona?.ttsVoice)
  if (!voice) {
    return c.json({ error: `No voice for engine "${engineId}" — set one on the engine or on the persona card` }, 400)
  }

  try {
    const stream = await ttsService.synthesize(engineId, { ...request, voice })
    // A streaming engine answers PCM: raw bytes pass through, a container goes
    // through ffmpeg. An engine whose transcode has no ffmpeg to run is the one
    // miss — it keeps its own bytes below, with the content type they had.
    const config = ttsService.getEngine(engineId)?.pcm
    const pcm = config && pcmStream(stream, config)
    if (pcm) {
      return new Response(pcm, {
        status: 200,
        headers: {
          'Content-Type': pcmContentType(config),
          'Cache-Control': 'no-store',
          'Transfer-Encoding': 'chunked',
        },
      })
    }
    // Stream is already a ReadableStream<Uint8Array> from the engine — pipe
    // it directly. Content-Length isn't known up front for a streamed body;
    // Transfer-Encoding: chunked is the correct signal here.
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'Transfer-Encoding': 'chunked',
      },
    })
  } catch (e) {
    if (errorMessage(e).startsWith('Unknown TTS engine')) return c.json({ error: errorMessage(e) }, 400)
    return c.json({ error: errorMessage(e) }, 500)
  }
})

export default app
