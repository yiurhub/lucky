// TTS panel — the engines a character can speak through (each carrying the
// request body template it posts) and the voice registry those voices come
// from. Which voice an engine speaks with is the registry's business, not this
// form's; the provider's request shape is the backend's, so nothing here posts
// a body.

import { useEffect, useState } from 'react'
import {
  Button,
  RefreshButton,
  EmptyState,
  Badge,
  AdaptiveGridSkeleton,
  LoadingIndicator,
} from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { listProviders, type Provider } from '@lucky/client-runtime/apis/providers.js'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import css from './tts-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './tts/locales.js'
import {
  addTtsVoice,
  deleteTtsEngine,
  deleteTtsVoice,
  installFfmpeg,
  setTtsDecoder,
  ttsDecoders,
  ttsEngines,
  ttsVoices,
  updateTtsEngine,
  updateTtsVoice,
  type EnginesInfo,
  type TtsDecoders,
  type TtsEngine,
  type TtsProviderInfo,
  type TtsVoice,
  type TtsVoices,
} from '@lucky/client-runtime/apis/tts.js'
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { VoiceRegistryCard } from './tts/voice-registry'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'

const TTS_CARD_PX = 116
const DECODER_CARD_PX = 92

const m = makeScoped(css)

export function TtsPanel(): React.JSX.Element {
  const t = useT(NS)
  const [activeEngine, setActiveEngine] = useState<string>('')
  // Engine list doubles as the load flag — null until the first read lands,
  // so the skeleton branch below is reachable (an empty list means "none
  // configured", which is a different, later state).
  const [allEngines, setAllEngines] = useState<EnginesInfo['engines'] | null>(null)
  const [providers, setProviders] = useState<TtsProviderInfo[]>([])
  const [providerRows, setProviderRows] = useState<Provider[]>([])
  const [voices, setVoices] = useState<TtsVoices>({})
  // Decoder row — null until the first read lands, like the engine list.
  const [decoders, setDecoders] = useState<TtsDecoders | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  async function refreshEngines(): Promise<void> {
    const info = await ttsEngines()
    if (info.active) setActiveEngine(info.active)
    setAllEngines(Array.isArray(info.engines) ? info.engines : [])
    setProviders(Array.isArray(info.providers) ? info.providers : [])
  }

  // The picker's rows as the current read describes them: an item this machine
  // cannot run says so in its `sub` line, and `wasm` is the default both before
  // the read lands and when the backend does not name it. The panel is only as
  // wide as the trigger, so the note is a word — a pill's bulk would eat the
  // room the name needs.
  /** How the two decoders read in the picker. `wasm` is the built-in default;
   *  `ffmpeg` has to be downloaded before the backend will accept it. */
  const decoderItems: { value: 'wasm' | 'ffmpeg'; label: string }[] = [
    { value: 'wasm', label: t('decoder.wasm') },
    { value: 'ffmpeg', label: t('decoder.ffmpeg') },
  ]
  const decoderRows = decoderItems.map((it) => {
    const status = decoders?.decoders.find(d => d.id === it.value)
    const available = status?.available ?? it.value === 'wasm'
    return {
      ...it,
      available,
      detail: status?.detail,
      desc: it.value === 'wasm' ? t('decoder.wasmDesc') : t('decoder.ffmpegDesc'),
    }
  })
  async function loadAll(): Promise<void> {
    await Promise.all([
      refreshEngines(),
      ttsVoices().then(setVoices),
      refreshDecoders(),
      listProviders().then((r) => { setProviderRows(r.providers) }).catch(() => { /* TTS cards fall back to provider id */ }),
    ])
  }
  function refreshNow(): void {
    setRefreshing(true)
    void loadAll().catch(() => {
      /* keep last good */
    }).finally(() => { setRefreshing(false) })
  }

  useEffect(() => {
    void loadAll().catch(() => {
      setAllEngines([])
    })
  }, [])
  useRefreshOnActivate(() => {
    void loadAll().catch(() => {
      /* keep last good */
    })
  })

  // The install runs in the backend; its start and settle arrive on the bus
  // (relayed over the event socket), so the panel re-reads the decoder row by
  // subscription instead of polling while the download is in flight.
  useEffect(() => connectEvents(
    (event, payload) => {
      if (event === 'gateway.ready') {
        // A reconnect can miss the settle event; resync once the socket is live.
        void refreshDecoders().catch(() => { /* keep last good */ })
        return
      }
      if (event !== 'tts.decoders-changed') return
      void refreshDecoders().catch(() => { /* keep last good */ })
      const p = (payload ?? {}) as { ok?: unknown; error?: unknown }
      if (p.ok === false) {
        const error = typeof p.error === 'string' && p.error !== '' ? p.error : t('common.unknownError')
        bus.emit('ui:toast', { text: t('toast.ffmpegInstallFailed', { error }), durationMs: 4000 })
      }
    },
    () => undefined,
  ), [])

  async function refreshDecoders(): Promise<void> {
    setDecoders(await ttsDecoders())
  }

  /** Pick a decoder. The backend refuses one this machine cannot run, so
   *  picking an uninstalled decoder is its download instead — the item is
   *  where the affordance lives, and selecting it is what the user meant. */
  async function pickDecoder(id: 'wasm' | 'ffmpeg'): Promise<void> {
    if (!decoderRows.find(d => d.value === id)?.available) {
      if (decoders?.installing) {
        bus.emit('ui:toast', { text: t('toast.ffmpegDownloading'), durationMs: 2500 })
      } else {
        await installFFmpeg()
      }
      return
    }
    try {
      const r = await setTtsDecoder(id)
      if (!r.ok) {
        bus.emit('ui:toast', { text: t('toast.decoderSwitchFailed', { error: r.error }), durationMs: 3000 })
        return
      }
      await refreshDecoders()
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.decoderSwitchFailed', { error: errorMessage(e) }), durationMs: 4000 })
    }
  }

  /** Start the ffmpeg download; the settle event above flips the row. */
  async function installFFmpeg(): Promise<void> {
    try {
      const r = await installFfmpeg()
      if (!r.ok) {
        bus.emit('ui:toast', { text: t('toast.ffmpegInstallFailed', { error: r.error }), durationMs: 4000 })
        return
      }
      await refreshDecoders()
      bus.emit('ui:toast', { text: t('toast.ffmpegInstalling'), durationMs: 3000 })
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.ffmpegInstallFailed', { error: errorMessage(e) }), durationMs: 4000 })
    }
  }

  async function deleteEngine(providerId: string, modelId: string): Promise<void> {
    try {
      const r = await deleteTtsEngine(providerId, modelId)
      if (!r.ok) {
        bus.emit('ui:toast', { text: t('toast.deleteEngineFailed', { error: r.error }), durationMs: 3000 })
        return
      }
      await refreshEngines()
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.deleteEngineFailed', { error: errorMessage(e) }), durationMs: 4000 })
    }
  }

  /** Promote an engine to `defaults.tts.primary`. Reuses the same
   *  updateEngine call the edit modal uses — `url` is optional on the
   *  schema, so this works for the url-less `edge` engine too. */
  async function promoteEngineToActive(e: TtsEngine): Promise<void> {
    try {
      const body: { displayName: string; url?: string; setActive: true } = {
        displayName: e.displayName,
        setActive: true,
      }
      if (e.url) body.url = e.url
      const r = await updateTtsEngine(e.providerId, e.modelId, body)
      if (!r.ok) {
        bus.emit('ui:toast', { text: t('toast.switchFailed', { error: r.error }), durationMs: 3000 })
        return
      }
      await refreshEngines()
      bus.emit('ui:toast', { text: t('toast.switched', { name: e.displayName }), durationMs: 2000 })
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.switchFailed', { error: errorMessage(e) }), durationMs: 4000 })
    }
  }

  /** Point the active engine at one of its provider's voices — the library's
   *  select action, and the engine row's own `voice`. The same update call the
   *  edit modal uses; the field is omitted elsewhere so nothing clears it. */
  async function selectVoice(voiceId: string): Promise<void> {
    const e = allEngines?.find(x => x.id === activeEngine)
    if (!e) return
    try {
      const body: { displayName: string; url?: string; voice: string } = { displayName: e.displayName, voice: voiceId }
      if (e.url) body.url = e.url
      const r = await updateTtsEngine(e.providerId, e.modelId, body)
      if (!r.ok) {
        bus.emit('ui:toast', { text: t('toast.voiceSwitchFailed', { error: r.error }), durationMs: 3000 })
        return
      }
      await refreshEngines()
    } catch (err) {
      bus.emit('ui:toast', { text: t('toast.voiceSwitchFailed', { error: errorMessage(err) }), durationMs: 4000 })
    }
  }

  // Every write answers with the provider's list as it stands, so the registry
  // never re-reads what it just changed.
  async function writeVoice(
    providerId: string,
    write: () => Promise<BackendEnvelope<{ ok: true; providerId: string; voices: TtsVoice[] }>>,
  ): Promise<void> {
    const r = await write().catch((e: unknown) => ({ ok: false as const, error: errorMessage(e) }))
    if (!r.ok) {
      const message = r.error ?? t('common.unknownError')
      bus.emit('ui:toast', { text: t('toast.voiceWriteFailed', { error: message }), durationMs: 3000 })
      // Let the add/edit modal see the rejection so it stays open with the
      // inline error instead of closing on a false success.
      throw new Error(message)
    }
    setVoices(v => ({ ...v, [providerId]: r.data.voices }))
  }

  return (
    <>
      {/* One flat page — three titled zones (decoder / engines / voice
          registry) in a single panel-page flow, one spacing cadence. No
          page-level header: each zone's title row IS the heading, with its add
          action at the right edge. */}
      <section className={`panel-page ${m('tts-panel')}`}>
        <header className="panel-page-head">
          <div className="panel-page-title">
            <h3>{t('page.title')}</h3>
            <span className="panel-page-sub">{t('panel.subtitle')}</span>
          </div>
          <div className="panel-page-actions">
            <RefreshButton
              label={t('actions.refresh')}
              busyLabel={t('actions.refreshing')}
              busy={refreshing}
              onClick={refreshNow}
            />
          </div>
        </header>
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">{t('decoder.zone')}</span>
          <span className="skills-zone-meta">
            {t('decoder.meta')}
          </span>
        </div>
        {decoders === null ? (
          <AdaptiveGridSkeleton
            rowHeight={DECODER_CARD_PX}
            min={2}
            max={2}
            className={m('tts-decoder-grid')}
            itemClassName={m('tts-card is-skeleton')}
          />
        ) : (
          <div className={m('tts-decoder-grid')}>
            {decoderRows.map((d) => {
              const isSelected = decoders.selected === d.value
              return (
                <button
                  key={d.value}
                  type="button"
                  className={m(`tts-card tts-decoder-card${isSelected ? ' is-active' : ''}${d.available ? '' : ' is-missing'}`)}
                  aria-pressed={isSelected}
                  data-decoder={d.value}
                  data-selected={isSelected ? '' : undefined}
                  onClick={() => { void pickDecoder(d.value) }}
                >
                  <span className={m('tts-card-art')} aria-hidden="true">
                    <Icon name={d.value === 'wasm' ? 'terminal' : 'play'} size={18} />
                  </span>
                  <span className={m('tts-card-body')}>
                    <span className={m('tts-card-title-row')}>
                      <span className={m('tts-card-name')}>{d.label}</span>
                      {isSelected ? <Badge variant="success">{t('panel.activeTag')}</Badge> : null}
                      {d.available ? null : (
                        <span className={m('tts-card-chip')}>
                          {decoders.installing ? <LoadingIndicator size={11} /> : <Icon name="download" size={11} />}
                          {decoders.installing ? t('decoder.downloading') : t('decoder.notInstalled')}
                        </span>
                      )}
                    </span>
                    <span className={m('tts-card-desc')}>{d.desc}</span>
                    <span className={m('tts-card-meta')}>
                      {d.available ? (d.detail ?? t('decoder.ready')) : (decoders.installing ? t('decoder.downloading') : t('decoder.selectDownload'))}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}

        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">{t('panel.enginesEyebrow')}</span>
          <span className="skills-zone-meta">
            {t('engines.meta')}
          </span>
        </div>
        {allEngines === null ? (
          <AdaptiveGridSkeleton
            rowHeight={TTS_CARD_PX}
            staggerMs={35}
            // Splits the room with the voice zone below, which loads on the
            // same read.
            share={2}
            className={m('tts-engine-grid')}
            itemClassName={m('tts-card is-skeleton')}
          />
        ) : allEngines.length === 0 ? (
          <EmptyState
            variant="empty"
            title={t('engines.emptyTitle')}
            hint={t('engines.emptyHint')}
          />
        ) : (
          <div className={m('tts-engine-grid')}>
            {allEngines.map((e) => {
              const isActive = e.id === activeEngine
              const provider = providerRows.find(p => p.id === e.providerId)
              const providerName = provider?.displayName ?? providers.find(p => p.id === e.providerId)?.id ?? e.providerId
              const modelName = provider?.models.find(m => m.id === e.modelId)?.name
              const voiceName = voices[e.providerId]?.find(v => v.id === e.voice)?.name ?? e.voice
              return (
                <article
                  key={e.id}
                  className={m(`tts-card tts-engine-card${isActive ? ' is-active' : ''}`)}
                  data-engine={e.id}
                  data-active={isActive ? '' : undefined}
                >
                  <div className={m('tts-card-main')}>
                    <span className={m('tts-card-art')} aria-hidden="true">
                      <ProviderIcon
                        icon={provider?.icon}
                        iconUrl={provider?.iconUrl}
                        name={providerName}
                        color={provider?.iconColor}
                        size={26}
                      />
                    </span>
                    <div className={m('tts-card-body')}>
                      <div className={m('tts-card-title-row')}>
                        <span className={m('tts-card-name')}>{e.displayName}</span>
                        {isActive ? <Badge variant="success">{t('panel.activeTag')}</Badge> : null}
                      </div>
                      <code className={m('tts-card-id')} title={e.id}>{e.id}</code>
                      <div className={m('tts-card-tags')}>
                        <span className={m('tts-tag')} title={`${t('engines.provider')}: ${providerName}`}>
                          <Icon name="globe" size={11} />
                          {providerName}
                        </span>
                        {modelName ? (
                          <span className={m('tts-tag')} title={`${t('engines.model')}: ${e.modelId}`}>
                            <Icon name="database" size={11} />
                            {modelName}
                          </span>
                        ) : null}
                        {e.stream ? (
                          <span className={m('tts-tag')}>
                            <Icon name="play" size={11} />
                            {`${e.stream} · ${e.rate ?? 24000}Hz/${e.channels ?? 1}ch`}
                          </span>
                        ) : (
                          <span className={m('tts-tag is-muted')}>
                            <Icon name="file" size={11} />
                            {t('engines.noStream')}
                          </span>
                        )}
                        {e.voice ? (
                          <span className={m('tts-tag')} title={`${t('engines.voice')}: ${e.voice}`}>
                            <Icon name="voice-on" size={11} />
                            {voiceName}
                          </span>
                        ) : (
                          <span className={m('tts-tag is-muted')}>
                            <Icon name="voice-off" size={11} />
                            {t('engines.noVoice')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className={m('tts-card-actions')}>
                    {isActive ? null : (
                      <Button
                        variant="ghost"
                        iconOnly
                        aria-label={t('common.switch')}
                        title={t('common.switch')}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          void promoteEngineToActive(e)
                        }}
                      >
                        <Icon name="arrow-up-right" size={12} />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      iconOnly
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      className="list-del"
                      onClick={(ev) => {
                        ev.stopPropagation()
                        void deleteEngine(e.providerId, e.modelId)
                      }}
                    >
                      <Icon name="trash" size={14} />
                    </Button>
                  </div>
                  <div className={m('tts-card-url')} title={e.url ?? ''}>
                    <Icon name="globe" size={11} />
                    <span>{e.url ?? t('engines.builtinNoUrl')}</span>
                  </div>
                </article>
              )
            })}
          </div>
        )}

        <VoiceRegistryCard
          activeEngine={activeEngine}
          allEngines={allEngines}
          providers={providers}
          voices={voices}
          onAdd={async (providerId, voice) => {
            await writeVoice(providerId, () => addTtsVoice(providerId, voice))
          }}
          onRemove={async (providerId, voiceId) => {
            await writeVoice(providerId, () => deleteTtsVoice(providerId, voiceId))
          }}
          onUpdate={async (providerId, voiceId, next) => {
            await writeVoice(providerId, () =>
              updateTtsVoice(providerId, voiceId, {
                name: next.name,
                ...(next.description ? { description: next.description } : {}),
              }),
            )
          }}
          onSelect={selectVoice}
        />
      </section>

    </>
  )
}
