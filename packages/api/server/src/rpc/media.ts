/** Live2D, TTS and reference-completion methods behind the client RPC surface.
 *  Model bytes stay on the static `/media` transport; every JSON read/write
 *  and TTS synthesis rides these handlers. */
import { z } from 'zod'
import type { AgentContext } from '@lucky/agent-contract'
import { DEFAULT_SESSION } from '@lucky/agent/index.js'
import { getAgentContext, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { dispatch, EVENTS } from '@lucky/events'
import { listModels, modelResources, resolveModel, watchModelTree } from '@lucky/live2d/models.js'
import { getSessionPersona } from '@lucky/persona'
import type { TtsService, Voice } from '@lucky/tts'
import { decoderStatus, ffmpegInstalling, installFfmpeg as startFfmpegInstall, selectedDecoder } from '@lucky/tts/decoders.js'
import { pcmContentType, pcmStream } from '@lucky/tts/pcm.js'
import { loadConfig, reloadConfig, writeConfig } from '@lucky/settings/store.js'
import { addProvider, getEffectiveProvider, getEffectiveProviders, updateProvider } from '@lucky/providers'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import { CreateEngineSchema, TTSRequestSchema, UpdateEngineSchema } from '@lucky/api-server/schemas.js'

type Handler = (input: Record<string, unknown>) => unknown

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

// ── Live2D ─────────────────────────────────────────────────────────

const DispatchSchema = z.object({
  kind: z.enum(['motion', 'expression']),
  name: z.string().max(128),
  index: z.number().int().nonnegative().optional(),
  file: z.string().max(256).optional(),
  mode: z.enum(['replace', 'stack']).optional(),
})

let stopModelWatch: (() => void) | null = null

/** Watch the model tree once; a model installed or removed under
 *  `~/.lucky/live2d` announces `live2d:changed` so windows re-evaluate which
 *  personas resolve to a model. */
function ensureModelWatch(): void {
  if (stopModelWatch !== null) return
  stopModelWatch = watchModelTree(() => { dispatch('live2d:changed') })
}

const live2d: Record<string, Handler> = {
  async listModels() {
    ensureModelWatch()
    return { models: await listModels() }
  },
  async model(input) {
    const id = str(input.id)
    const manifest = await resolveModel(id)
    if (manifest === null) throw new Error('model not found')
    const file = `/media/live2d/files/${id}/${manifest}`
    // The stage only needs the URL; the persona/action panels ask for the
    // vocabulary. Skipping the manifest/DisplayInfo parse on the stage path
    // removes one read + resolve from the first paint.
    const withResources = input.resources !== false && input.resources !== 0 && input.resources !== '0'
    if (!withResources) return { url: file }
    return { url: file, resources: await modelResources(id) }
  },
  async getPrompt() {
    const instructions = await getAgentContext().then(ctx => ctx.instructions).catch(() => undefined)
    if (!instructions) return { prompt: '' }
    try {
      return { prompt: await instructions.read() }
    } catch (e) {
      throw new Error(`提示词不可读：${errorMessage(e)}`)
    }
  },
  async setPrompt(input) {
    const parsed = z.object({ prompt: z.string() }).safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const instructions = await getAgentContext().then(ctx => ctx.instructions).catch(() => undefined)
    if (!instructions) throw new Error('当前 agent 未提供提示词文件')
    try {
      await instructions.write(parsed.data.prompt)
    } catch (e) {
      throw new Error(`提示词未保存：${errorMessage(e)}`)
    }
    return { ok: true, prompt: parsed.data.prompt }
  },
  dispatch(input) {
    const parsed = DispatchSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    dispatch('live2d:dispatch', parsed.data)
    return { ok: true }
  },
}

// ── TTS ────────────────────────────────────────────────────────────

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

/** Write one provider's list into `defaults.tts.voices`. The written list is
 *  the RESOLVED one, so editing or removing a built-in shadows the built-in
 *  table from then on — the registry the picker shows is the one that sticks. */
function writeVoices(providerId: string, list: Voice[]): void {
  const cfg = loadConfig()
  cfg.defaults.tts.voices = { ...cfg.defaults.tts.voices, [providerId]: list }
  writeConfig(cfg)
  reloadConfig()
}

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
const SelectDecoderSchema = z.object({ selected: z.enum(['wasm', 'ffmpeg']) })

function decoders() {
  return { selected: selectedDecoder(), installing: ffmpegInstalling(), decoders: decoderStatus() }
}

async function resolveTts(): Promise<TtsService> {
  const service = (await getAgentContext()).tts
  if (!service) throw new Error('TTS service unavailable')
  return service
}

const tts: Record<string, Handler> = {
  async listEngines() {
    const tts = await resolveTts()
    const cfg = loadConfig()
    return {
      active: cfg.defaults.tts.primary,
      engines: tts.listEngines(),
      providers: Object.entries(getEffectiveProviders()).map(([id, p]) => ({ id, baseUrl: p.baseUrl })),
    }
  },
  async createEngine(input) {
    const parsed = CreateEngineSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const { providerId, modelId, displayName, url, voice, preset, stream, rate, channels, setActive } = parsed.data
    const { baseUrl, apiKey, api } = parsed.data
    const cfg = loadConfig()
    const store = getEffectiveProvider(providerId)
    // An unknown provider id is a provider the engine brings into being: the
    // create carries its address and protocol, and the engine is its first row.
    if (!store && !baseUrl) {
      throw new Error(`Provider "${providerId}" not found — pass baseUrl to create it`)
    }
    if (store?.models.some(m => m.id === modelId)) {
      throw new Error(`Model "${modelId}" already exists in provider "${providerId}"`)
    }
    const { source: _source, ...storeFacts } = store ?? {}
    const providerPayload = {
      ...storeFacts,
      baseUrl: store?.baseUrl ?? baseUrl,
      apiKey: store?.apiKey ?? apiKey ?? '',
      api: store?.api ?? api ?? 'openai_chat',
      models: [...(store?.models ?? []), { id: modelId, name: displayName, input: ['tts'], url }],
    }
    try {
      if (store) await updateProvider(providerId, providerPayload)
      else await addProvider(providerId, providerPayload)
    } catch (e) {
      throw new Error(errorMessage(e))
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
    const tts = await resolveTts()
    tts.rebuild()
    return { ok: true, engineId, active: cfg.defaults.tts.primary, engines: tts.listEngines() }
  },
  async updateEngine(input) {
    const providerId = str(input.providerId)
    const modelId = str(input.modelId)
    const parsed = UpdateEngineSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const tts = await resolveTts()
    const provider = getEffectiveProvider(providerId)
    if (provider) {
      const idx = provider.models.findIndex(m => m.id === modelId)
      if (idx < 0) throw new Error(`Model "${modelId}" not found in provider "${providerId}"`)
      const modelPatch: { name: string; url?: string } = { name: parsed.data.displayName }
      if (parsed.data.url !== undefined) modelPatch.url = parsed.data.url
      const nextModel = { ...provider.models[idx], ...modelPatch }
      const { source: _source, ...providerFacts } = provider
      const updated = { ...providerFacts, models: provider.models.map((m, i) => (i === idx ? nextModel : m)) }
      try {
        await updateProvider(providerId, updated)
      } catch (e) {
        throw new Error(errorMessage(e))
      }
    }
    // `voice: ""` is a real patch — it clears the engine's voice back to the
    // provider's first built-in. Only an absent field leaves it alone. The
    // streaming mode rides the config the way the voice does, so it reaches an
    // engine no provider row backs (`edge`) exactly like one that has a row.
    if (parsed.data.voice !== undefined || parsed.data.preset !== undefined || parsed.data.stream !== undefined) {
      // The engine's own id, not the path pair: the built-in engine is registered
      // as `edge`, which splits into the `edge`/`edge` pair its row reports.
      const row = tts.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
      if (row) {
        if (parsed.data.voice !== undefined) writeEngineVoice(row.id, parsed.data.voice)
        if (parsed.data.preset !== undefined) writeEnginePreset(row.id, parsed.data.preset)
        if (parsed.data.stream !== undefined) {
          writeEngineStream(row.id, parsed.data.stream, parsed.data.rate, parsed.data.channels)
        }
      }
    }
    tts.rebuild()
    let active = loadConfig().defaults.tts.primary
    if (parsed.data.setActive) {
      const engine = tts.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
      if (engine) {
        const cfg = loadConfig()
        cfg.defaults.tts.primary = engine.id
        writeConfig(cfg)
        reloadConfig()
        active = engine.id
      }
    }
    const engine = tts.listEngines().find(e => e.providerId === providerId && e.modelId === modelId)
    return { ok: true, engine, engines: tts.listEngines(), active }
  },
  async deleteEngine(input) {
    const providerId = str(input.providerId)
    const modelId = str(input.modelId)
    const tts = await resolveTts()
    const provider = getEffectiveProvider(providerId)
    if (!provider) throw new Error(`Provider "${providerId}" not found`)
    if (!provider.models.some(m => m.id === modelId)) {
      throw new Error(`Model "${modelId}" not found in provider "${providerId}"`)
    }
    const engineId = `${providerId}/${modelId}`
    const cfg = loadConfig()
    const wasActive = cfg.defaults.tts.primary === engineId
    const { source: _source, ...providerFacts } = provider
    const updated = { ...providerFacts, models: provider.models.filter(m => m.id !== modelId) }
    try {
      await updateProvider(providerId, updated)
    } catch (e) {
      throw new Error(errorMessage(e))
    }
    if (cfg.defaults.tts.engineVoices?.[engineId]) writeEngineVoice(engineId, '')
    if (cfg.defaults.tts.enginePresets?.[engineId]) writeEnginePreset(engineId, undefined)
    if (cfg.defaults.tts.engineStreams?.[engineId]) writeEngineStream(engineId, '')
    tts.rebuild()
    let active = loadConfig().defaults.tts.primary
    if (wasActive) {
      const fresh = loadConfig()
      fresh.defaults.tts.primary = tts.listEngines()[0]?.id ?? ''
      writeConfig(fresh)
      reloadConfig()
      active = fresh.defaults.tts.primary
    }
    return { ok: true, active, engines: tts.listEngines() }
  },
  async listVoices(input) {
    const tts = await resolveTts()
    const providerId = str(input.providerId)
    return providerId ? { providerId, voices: tts.voicesFor(providerId) } : { voices: tts.voicesAll() }
  },
  async addVoice(input) {
    const parsed = AddVoiceSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const tts = await resolveTts()
    const { providerId, id, name, description } = parsed.data
    const list = tts.voicesFor(providerId)
    if (list.some(v => v.id === id)) throw new Error(`Voice "${id}" already exists`)
    writeVoices(providerId, [...list, { id, name, ...(description ? { description } : {}) }])
    return { ok: true, providerId, voices: tts.voicesFor(providerId) }
  },
  async updateVoice(input) {
    const providerId = str(input.providerId)
    const voiceId = str(input.voiceId)
    const parsed = VoiceSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const tts = await resolveTts()
    const list = tts.voicesFor(providerId)
    const current = list.find(v => v.id === voiceId)
    if (!current) throw new Error(`Voice "${voiceId}" not found`)
    const name = parsed.data.name ?? current.name
    const description = parsed.data.description ?? current.description
    const next: Voice = { id: voiceId, name, ...(description ? { description } : {}) }
    writeVoices(providerId, list.map(v => (v.id === voiceId ? next : v)))
    return { ok: true, providerId, voices: tts.voicesFor(providerId) }
  },
  async deleteVoice(input) {
    const providerId = str(input.providerId)
    const voiceId = str(input.voiceId)
    const tts = await resolveTts()
    const list = tts.voicesFor(providerId)
    if (!list.some(v => v.id === voiceId)) throw new Error(`Voice "${voiceId}" not found`)
    writeVoices(providerId, list.filter(v => v.id !== voiceId))
    return { ok: true, providerId, voices: tts.voicesFor(providerId) }
  },
  getDecoders() {
    return decoders()
  },
  setDecoder(input) {
    const parsed = SelectDecoderSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const { selected } = parsed.data
    const status = decoderStatus().find(d => d.id === selected)
    if (!status?.available) {
      throw new Error(`decoder "${selected}" is not available${status?.detail ? `: ${status.detail}` : ''}`)
    }
    const cfg = loadConfig()
    // `defaults.tts.decoder`, written through the same load/write/reload pair
    // every other TTS setting uses.
    cfg.defaults.tts.decoder = selected
    writeConfig(cfg)
    reloadConfig()
    return { ok: true, ...decoders() }
  },
  installFfmpeg() {
    const started = startFfmpegInstall((result) => {
      dispatch(EVENTS.TTS_DECODERS_CHANGED, { installing: false, ...result })
    })
    if (!started) return { ok: true }
    dispatch(EVENTS.TTS_DECODERS_CHANGED, { installing: true })
    return { started: true }
  },
  async synthesize(input) {
    const parsed = TTSRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    // The character whose speech this is picks the engine and the voice; a
    // caller naming no session hears the global default. `sessionId` is ours —
    // the engine spreads the rest of the body to its provider, so it is taken
    // out here.
    const { sessionId, voice: namedVoice, ...request } = parsed.data
    const tts = await resolveTts()
    const persona = sessionId ? await getSessionPersona(sessionId) : null
    const engineId = persona ? tts.engineForPersona(persona) : loadConfig().defaults.tts.primary
    if (!engineId) throw new Error('No TTS engine is configured')
    const voice = namedVoice || tts.voiceFor(engineId, persona?.ttsVoice)
    if (!voice) throw new Error(`No voice for engine "${engineId}" — set one on the engine or on the persona card`)
    const stream = await tts.synthesize(engineId, { ...request, voice })
    // A streaming engine answers PCM: raw bytes pass through, a container goes
    // through ffmpeg. An engine whose transcode has no ffmpeg to run keeps its
    // own bytes below, with the content type they had.
    const config = tts.getEngine(engineId)?.pcm
    const pcm = config === undefined ? undefined : pcmStream(stream, config)
    const body = config !== undefined && pcm !== undefined ? pcm : stream
    const contentType = config !== undefined && pcm !== undefined ? pcmContentType(config) : 'audio/mpeg'
    const bytes = new Uint8Array(await new Response(body).arrayBuffer())
    return { base64: Buffer.from(bytes).toString('base64'), contentType }
  },
}

// ── References ─────────────────────────────────────────────────────

const log = logger('references-rpc')

/** Session ids already reported as agent-less — the trigger fires at keystroke
 *  rate, so one warn per session keeps the state visible without flooding. */
const warnedAgentless = new Set<string>()

/** The agent a completion request addresses: the live one, else the session's
 *  persisted log opened the way dsh opens it for the same keystroke. A session
 *  with no persisted log settles empty. */
async function requestAgent(sid: string | undefined): Promise<{ ctx: AgentContext; agent: unknown } | null> {
  if (!isAgentRuntimeReady()) return null
  const id = sid || DEFAULT_SESSION
  try {
    const ctx = await getAgentContext()
    const agent = await (await getAgentTurns()).ensure(id)
    if (agent) {
      warnedAgentless.delete(id)
      return { ctx, agent }
    }
  } catch (e) {
    log.warn({ sid: id, err: errorMessage(e) }, 'reference proxy: agent unavailable — empty candidates')
    return null
  }
  if (!warnedAgentless.has(id)) {
    warnedAgentless.add(id)
    log.warn({ sid: id }, 'reference proxy: session has no agent — empty candidates')
  }
  return null
}

const references: Record<string, Handler> = {
  async listFileReferences(input) {
    const hit = await requestAgent(str(input.sessionId) || undefined)
    if (!hit) return []
    try {
      const refs = hit.ctx.fileReferences
      if (!refs) return []
      return await refs.list(hit.agent, str(input.query))
    } catch (e: unknown) {
      if ((e as Error | null)?.name !== 'AbortError') log.warn({ err: errorMessage(e) }, 'file-references failed')
      return []
    }
  },
  async listSessionReferences(input) {
    const hit = await requestAgent(str(input.sessionId) || undefined)
    if (!hit) return []
    try {
      const resolver = hit.ctx.sessionReferenceResolver
      if (!resolver) return []
      return await resolver.remoteExportCandidates(hit.agent, str(input.query))
    } catch (e: unknown) {
      if ((e as Error | null)?.name !== 'AbortError') log.warn({ err: errorMessage(e) }, 'session-references failed')
      return []
    }
  },
  async listCommands(input) {
    const hit = await requestAgent(str(input.sessionId) || undefined)
    if (!hit) return []
    try {
      return hit.ctx.commands.list(hit.agent)
    } catch (e: unknown) {
      log.warn({ err: errorMessage(e) }, 'commands list failed')
      return []
    }
  },
}

export const handlers: Record<string, (input: Record<string, unknown>) => unknown> = {
  ...Object.fromEntries(Object.entries(live2d).map(([k, v]) => [`live2d.${k}`, v])),
  ...Object.fromEntries(Object.entries(tts).map(([k, v]) => [`tts.${k}`, v])),
  ...Object.fromEntries(Object.entries(references).map(([k, v]) => [`references.${k}`, v])),
}
