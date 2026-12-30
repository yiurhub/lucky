import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@lucky/agent-contract'
import createLogger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { loadConfig } from '@lucky/settings/store.js'

const log = createLogger('stt')

export type StatusPhase = 'downloading' | 'paused' | 'loading' | 'ready' | 'error'

/** The channels a run reports on. They are the desktop renderer's IPC channel
 *  names verbatim. */
export type VoiceChannel = 'voice:status' | 'voice:listening' | 'voice:transcript' | 'voice:download-done'

/** Where a run reports: one call per event, payload shaped like the channel's.
 *  A throwing sink is swallowed so a gone consumer cannot break a run. */
export type VoiceSink = (channel: VoiceChannel, payload?: unknown) => void

/** The `voice:status` payload — download progress, engine state, errors. */
export interface VoiceStatus {
  phase: StatusPhase
  progress?: number
  message?: string
  modelId?: string
}

/** One model row in the settings picker. `default` marks the provider's
 *  default model when the caller has not selected one explicitly. */
export interface VoiceModelInfo {
  id: string
  label: string
  displayLabel: string
  sizeBytes: number
  downloaded: boolean
  default?: boolean
}

/** One STT provider channel. Providers own their recognizer, model catalog and
 *  downloads; the service only routes requests, model management and the single
 *  active dictation session. */
export interface STTProvider {
  readonly id: string
  readonly displayName?: string
  /** Model ids this provider serves, in picker order; the first is its default. */
  modelIds(): readonly string[]
  listModels(): Promise<VoiceModelInfo[]> | VoiceModelInfo[]
  downloadModel?(sink: VoiceSink, modelId: string): Promise<void>
  removeModel?(modelId: string): Promise<void>
  pauseDownload?(modelId: string): boolean
  cancelDownload?(modelId: string): Promise<boolean>
  /** Whether this machine can run the provider; absent means always. */
  supported?(): boolean
  start(sink: VoiceSink, opts: { modelId?: string }): Promise<void>
  feed(buf: Buffer): void
  stop(sink: VoiceSink): void
  transcribe(pcm: Buffer, opts?: { modelId?: string; sink?: VoiceSink }): Promise<string>
}

const NO_SINK: VoiceSink = () => undefined

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Lucky's STT provider registry and dictation routing service. */
    stt: SttService
  }
}

declare module '@lucky/agent-contract' {
  interface AgentContext {
    /** Lucky's STT provider service on the host tree. */
    readonly stt?: SttService
  }
}

/** The Cordis service behind `ctx.stt`: provider registration, model management
 *  and dictation routing. */
export class SttService extends Service {
  private readonly providers = new Map<string, STTProvider>()
  private session: STTProvider | null = null
  private seq = 0

  constructor(ctx: Context) {
    super(ctx, 'stt')
    ctx.effect(() => () => {
      const active = this.session
      this.session = null
      active?.stop(NO_SINK)
      this.providers.clear()
    })
  }

  /** Register an STT provider channel; duplicate ids fail without replacing the
   *  first registration. The disposer clears any live session it owned. */
  register(provider: STTProvider): () => void {
    if (this.providers.has(provider.id)) throw new Error(`STT provider already registered: ${provider.id}`)
    this.providers.set(provider.id, provider)
    return () => {
      if (this.providers.get(provider.id) !== provider) return
      this.providers.delete(provider.id)
      if (this.session === provider) {
        this.session = null
        provider.stop(NO_SINK)
      }
    }
  }

  private ownerOf(modelId: string): STTProvider | undefined {
    for (const provider of this.providers.values()) {
      if (provider.modelIds().includes(modelId)) return provider
    }
    return undefined
  }

  /** Resolve the provider for a call. An explicit `modelId` routes to the
   *  provider that serves it; otherwise config `defaults.stt.provider` wins,
   *  then the first provider registered. */
  private providerFor(opts: { modelId?: string; providerId?: string } = {}): STTProvider | undefined {
    if (opts.providerId !== undefined && opts.providerId !== '') {
      const provider = this.providers.get(opts.providerId)
      if (!provider) throw new Error(`STT provider "${opts.providerId}" is not registered`)
      return provider
    }
    if (opts.modelId !== undefined && opts.modelId !== '') {
      const owner = this.ownerOf(opts.modelId)
      if (owner) return owner
    }
    const config = loadConfig().defaults.stt
    if (config?.provider) {
      const provider = this.providers.get(config.provider)
      if (!provider) throw new Error(`STT provider "${config.provider}" is not registered`)
      return provider
    }
    if (config?.modelId) {
      const owner = this.ownerOf(config.modelId)
      if (owner) return owner
    }
    return this.providers.values().next().value
  }

  private targetFor(opts: { modelId?: string } = {}): { provider: STTProvider; modelId?: string } {
    const provider = this.providerFor(opts)
    if (!provider) throw new Error('No STT provider is registered')
    const requested = opts.modelId || loadConfig().defaults.stt?.modelId
    return { provider, modelId: requested || undefined }
  }

  private providerForModel(modelId: string): STTProvider | undefined {
    if (modelId !== '') {
      const owner = this.ownerOf(modelId)
      if (owner) return owner
    }
    return this.providerFor()
  }

  /** Whether the resolved provider can run on this machine. */
  supported(): boolean {
    try {
      const provider = this.providerFor()
      return provider ? (provider.supported?.() ?? true) : false
    } catch {
      return false
    }
  }

  /** Return every registered provider's models with their download state. */
  async listVoiceModels(): Promise<VoiceModelInfo[]> {
    const providers = [...this.providers.values()]
    const settled = await Promise.allSettled(providers.map(provider => Promise.resolve(provider.listModels())))
    const rows: VoiceModelInfo[] = []
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        rows.push(...result.value)
      } else {
        log.warn({ provider: providers[index].id, err: errorMessage(result.reason) }, 'voice model list failed')
      }
    })
    return rows
  }

  /** Pre-download a model through the provider that serves it. */
  async downloadVoiceModel(sink: VoiceSink, modelId: string): Promise<void> {
    const provider = this.providerForModel(modelId)
    if (!provider) throw new Error('No STT provider is registered')
    if (!provider.downloadModel) throw new Error(`STT provider "${provider.id}" does not support model downloads`)
    await provider.downloadModel(sink, modelId)
  }

  /** Delete a downloaded model directory through its provider. */
  async removeVoiceModel(modelId: string): Promise<void> {
    const provider = this.providerForModel(modelId)
    if (!provider) throw new Error('No STT provider is registered')
    if (!provider.removeModel) throw new Error(`STT provider "${provider.id}" does not support model removal`)
    await provider.removeModel(modelId)
  }

  pauseVoiceDownload(modelId: string): boolean {
    const provider = this.providerForModel(modelId)
    return provider?.pauseDownload?.(modelId) ?? false
  }

  async cancelVoiceDownload(modelId: string): Promise<boolean> {
    const provider = this.providerForModel(modelId)
    if (!provider?.cancelDownload) return false
    return provider.cancelDownload(modelId)
  }

  /** Begin a dictation session; a prior session (or in-flight start) is torn
   *  down first. Streaming partials and the final transcript go to `sink`. */
  async startVoice(sink: VoiceSink, opts: { modelId?: string }): Promise<void> {
    const { provider, modelId } = this.targetFor(opts)
    this.stopVoice(sink)
    const seq = ++this.seq
    this.session = provider
    try {
      await provider.start(sink, { ...opts, ...(modelId === undefined ? {} : { modelId }) })
    } catch (e) {
      if (this.session === provider) this.session = null
      throw e
    }
    if (seq !== this.seq) provider.stop(sink)
  }

  /** Feed one 16 kHz mono 16-bit PCM buffer to the active dictation provider. */
  feedVoice(buf: Buffer): void {
    this.session?.feed(buf)
  }

  /** End the active dictation and emit its final transcript. */
  stopVoice(sink: VoiceSink): void {
    this.seq += 1
    const provider = this.session
    this.session = null
    provider?.stop(sink)
  }

  /** Transcribe one whole 16 kHz mono s16le clip through the selected provider. */
  async transcribePcm(
    pcm: Buffer,
    opts: { modelId?: string; sink?: VoiceSink } = {},
  ): Promise<string> {
    const { provider, modelId } = this.targetFor(opts)
    return provider.transcribe(pcm, { ...opts, ...(modelId === undefined ? {} : { modelId }) })
  }
}

export default SttService
