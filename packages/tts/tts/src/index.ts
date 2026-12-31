import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@lucky/agent-contract'
import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { getSessionPersona } from '@lucky/persona'
import { getEffectiveProviders, onStoreChange } from '@lucky/providers'
import { loadConfig, onConfigChange } from '@lucky/settings/store.js'
import type { Persona, Provider } from '@lucky/settings/store.js'
import type { PcmConfig } from './pcm.js'
import { prepareSpokenText } from './voice.js'
import { providerFromEngine, type Voice } from './voices.js'

const log = createLogger('tts')

/** One engine's preset: the request-body template its provider posts, from
 *  `defaults.tts.enginePresets`. Undefined when the engine uses its default body. */
export function enginePreset(engineId: string): Record<string, unknown> | undefined {
  return loadConfig().defaults.tts.enginePresets?.[engineId]
}

/** The TTS engine contract — return a ReadableStream of audio bytes rather than
 *  a buffered payload, so synthesis streams while memory stays flat. */
export interface TTSEngine {
  readonly id: string
  readonly displayName: string
  readonly url?: string
  /** Set when this engine's row streams PCM: the mode and the format its bytes
   *  end up in (`@lucky/tts/pcm.js`). Absent = whole-decode delivery. */
  readonly pcm?: PcmConfig
  synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
}

/** The `tts.synthesize` request body; the caller resolves `voice` first and
 *  hands the parsed request to the engine. */
export type TTSRequest = {
  text: string
  voice: string
  speed?: number
  volume?: number
  pitch?: number
}

/** One JSON engine descriptor. `provider` selects the registered provider
 *  channel that builds and runs the engine; `options` stays provider-owned. */
export interface TTSEngineSpec {
  readonly id: string
  readonly provider: string
  readonly displayName?: string
  readonly url?: string
  readonly options?: Record<string, unknown>
}

/** The live config and provider snapshot a provider resolves engines from. */
export interface TTSContext {
  readonly config: ReturnType<typeof loadConfig>['defaults']['tts']
  readonly providers: Readonly<Record<string, Provider>>
}

/** A TTS provider plugin's registration: one logic channel that discovers
 *  implicit engines (such as provider-backed models) and builds the engines
 *  routed to it by JSON descriptors. */
export interface TTSProvider {
  readonly id: string
  /** Engines this channel contributes without an explicit config row. */
  discover?(context: TTSContext): readonly TTSEngineSpec[]
  /** Build one engine from a descriptor routed to this provider. */
  createEngine(spec: TTSEngineSpec, context: TTSContext): TTSEngine
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Lucky's TTS provider registry and voice seam. */
    tts: TtsService
  }
}

declare module '@lucky/agent-contract' {
  interface AgentContext {
    /** Lucky's TTS provider service on the host tree. */
    readonly tts?: TtsService
  }
}

/** The Cordis service behind `ctx.tts`: provider channel registration, JSON
 *  engine routing, voices, persona resolution and streaming synthesis. */
export class TtsService extends Service {
  private readonly providers = new Map<string, TTSProvider>()
  private readonly voices = new Map<string, readonly Voice[]>()
  private readonly engines = new Map<string, TTSEngine>()

  constructor(ctx: Context) {
    super(ctx, 'tts')
    // Provider plugins register after this service exists; each registration
    // rebuilds the engine map, so the constructor only wires change tracking.
    ctx.effect(() => onConfigChange(() => { this.rebuild() }))
    // Provider models feed the HTTP provider's discovery, and the provider store
    // is written through dsh's settings section — not config.json.
    ctx.effect(() => onStoreChange(() => { this.rebuild() }))
    ctx.effect(() => () => {
      this.providers.clear()
      this.voices.clear()
      this.engines.clear()
    })
  }

  /** Register a provider channel; duplicate ids fail without replacing the
   *  first registration. The disposer removes this exact registration. */
  register(provider: TTSProvider): () => void {
    if (this.providers.has(provider.id)) throw new Error(`TTS provider already registered: ${provider.id}`)
    this.providers.set(provider.id, provider)
    this.rebuild()
    return () => {
      if (this.providers.get(provider.id) !== provider) return
      this.providers.delete(provider.id)
      this.rebuild()
    }
  }

  /** Register a provider's built-in voice table; duplicate tables fail without
   *  replacing the first registration. */
  registerVoices(providerId: string, voices: readonly Voice[]): () => void {
    if (this.voices.has(providerId)) throw new Error(`TTS voices already registered: ${providerId}`)
    const list = voices.map(v => ({ ...v }))
    this.voices.set(providerId, list)
    return () => {
      if (this.voices.get(providerId) === list) this.voices.delete(providerId)
    }
  }

  getEngine(id: string): TTSEngine | undefined {
    return this.engines.get(id)
  }

  listEngines() {
    return [...this.engines.values()].map((e) => {
      const slash = e.id.indexOf('/')
      const providerId = slash > 0 ? e.id.slice(0, slash) : e.id
      const voice = this.engineVoice(e.id)
      const preset = enginePreset(e.id)
      return {
        id: e.id,
        displayName: e.displayName,
        providerId,
        modelId: slash > 0 ? e.id.slice(slash + 1) : e.id,
        url: e.url,
        ...(voice ? { voice } : {}),
        ...(preset ? { preset } : {}),
        ...(e.pcm ? { stream: e.pcm.mode, rate: e.pcm.rate, channels: e.pcm.channels } : {}),
      }
    })
  }

  /** Rebuild engines from the provider plugins: discovered engines first, then
   *  explicit `defaults.tts.engines` JSON rows (which override by engine id). */
  rebuild(): void {
    const config = loadConfig().defaults.tts
    const providers = getEffectiveProviders()
    const context: TTSContext = { config, providers }
    const specs = new Map<string, TTSEngineSpec>()

    for (const provider of this.providers.values()) {
      if (!provider.discover) continue
      try {
        for (const spec of provider.discover(context)) specs.set(spec.id, spec)
      } catch (e) {
        log.error(`TTS provider ${provider.id} discovery failed: ${errorMessage(e)}`)
      }
    }
    for (const [id, descriptor] of Object.entries(config.engines ?? {})) {
      specs.set(id, { id, ...descriptor })
    }

    const next = new Map<string, TTSEngine>()
    for (const spec of specs.values()) {
      const provider = this.providers.get(spec.provider)
      if (!provider) {
        log.warn(`TTS engine ${spec.id}: unknown provider "${spec.provider}"`)
        continue
      }
      try {
        next.set(spec.id, provider.createEngine(spec, context))
      } catch (e) {
        log.error(`TTS engine ${spec.id} (${spec.provider}) failed to build: ${errorMessage(e)}`)
      }
    }
    this.engines.clear()
    for (const [id, engine] of next) this.engines.set(id, engine)
  }

  /** Synthesize via the given engine id, logging and rethrowing engine errors. */
  async synthesize(engineId: string, data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const resolved = this.engines.get(engineId)
    if (!resolved) throw new Error(`Unknown TTS engine: ${engineId}`)
    try {
      return await resolved.synthesize(data, signal)
    } catch (e) {
      log.error(`TTS ${engineId} failed: ${errorMessage(e)}`)
      throw e
    }
  }

  /** The voices the user added for a provider, or `[]` when they added none. */
  customVoices(providerId: string): Voice[] {
    return loadConfig().defaults.tts.voices?.[providerId] ?? []
  }

  /** The list a provider offers: the user's own while they have one, the
   *  plugin-registered built-ins otherwise. */
  voicesFor(providerId: string): Voice[] {
    const own = this.customVoices(providerId)
    return own.length > 0 ? own : [...(this.voices.get(providerId) ?? [])]
  }

  /** Every provider the registry knows, with the list each one resolves to. */
  voicesAll(): Record<string, Voice[]> {
    const ids = new Set([...this.voices.keys(), ...Object.keys(loadConfig().defaults.tts.voices ?? {})])
    const out: Record<string, Voice[]> = {}
    for (const id of ids) {
      const list = this.voicesFor(id)
      if (list.length) out[id] = list
    }
    return out
  }

  /** The voice an engine speaks with, as stored on its row. Empty when the
   *  engine names none. */
  engineVoice(engineId: string): string {
    return loadConfig().defaults.tts.engineVoices?.[engineId] ?? ''
  }

  /** The voice a character speaks with: the persona card's own, else the engine's,
   *  else the provider's first registered or user voice. */
  voiceFor(engineId: string, personaVoice?: string): string {
    return personaVoice || this.engineVoice(engineId) || this.voicesFor(providerFromEngine(engineId))[0]?.id || ''
  }

  /** The engine a character speaks through: its card's `ttsEngine` while that
   *  engine is still registered, else the global `defaults.tts.primary`. */
  engineForPersona(persona: Persona): string {
    const own = persona.ttsEngine && this.getEngine(persona.ttsEngine) ? persona.ttsEngine : ''
    return own || loadConfig().defaults.tts.primary
  }

  /** Synthesize one reply as speech. Undefined — the caller then delivers text
   *  as usual — when no engine/voice resolves, the spoken text is empty, or
   *  synthesis fails; a missing voice never costs the user their answer. */
  async synthesizeVoice(text: string, sessionId: string, speed?: number): Promise<Buffer | undefined> {
    try {
      const persona = await getSessionPersona(sessionId)
      const engineId = this.engineForPersona(persona)
      if (!engineId) return undefined
      const voice = this.voiceFor(engineId, persona.ttsVoice)
      if (!voice) return undefined
      const spoken = prepareSpokenText(text)
      if (!spoken) return undefined
      const rate = speed === undefined ? undefined : Math.max(0.25, Math.min(4, speed))
      const stream = await this.synthesize(engineId, {
        text: spoken,
        voice,
        ...(rate === undefined ? {} : { speed: rate }),
      })
      const bytes = Buffer.from(await new Response(stream).arrayBuffer())
      if (!bytes.length) {
        log.warn({ engineId, voice, chars: spoken.length }, 'voice synthesis returned no audio')
        return undefined
      }
      return bytes
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'voice synthesis failed')
      return undefined
    }
  }
}

export default TtsService
export { providerFromEngine, type Voice } from './voices.js'
export { prepareSpokenText } from './voice.js'
export { engineStream, type PcmConfig } from './pcm.js'
export { substituteTemplate, type TemplateVars } from './template.js'
