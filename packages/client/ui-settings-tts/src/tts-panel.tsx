// TTS panel — the engines a character can speak through (each carrying the
// request body template it posts) and the voice registry those voices come
// from. Which voice an engine speaks with is the registry's business, not this
// form's; the provider's request shape is the backend's, so nothing here posts
// a body.

import { useEffect, useState } from 'react'
import {
  DataRow,
  Button,
  RefreshButton,
  EmptyState,
  Badge,
  Dropdown,
  AdaptiveGridSkeleton,
  type DropdownItem,
} from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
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

// Row pitch of a real `.ui-data-row` (its measured box — `.ui-group` stacks
// them with no gap), for the adaptive count until a row is rendered and its
// real stride can be read off the DOM.
const TTS_ROW_PX = 61

const m = makeScoped(css)

export function TtsPanel(): React.JSX.Element {
  const t = useT(NS)
  const [activeEngine, setActiveEngine] = useState<string>('')
  // Engine list doubles as the load flag — null until the first read lands,
  // so the skeleton branch below is reachable (an empty list means "none
  // configured", which is a different, later state).
  const [allEngines, setAllEngines] = useState<EnginesInfo['engines'] | null>(null)
  const [providers, setProviders] = useState<TtsProviderInfo[]>([])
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
  const decoderItems: DropdownItem<'wasm' | 'ffmpeg'>[] = [
    { value: 'wasm', label: t('decoder.wasm') },
    { value: 'ffmpeg', label: t('decoder.ffmpeg') },
  ]
  const decoderRows = decoderItems.map((it) => {
    const available = decoders?.decoders.find(d => d.id === it.value)?.available ?? it.value === 'wasm'
    if (available) return { ...it, available }
    return { ...it, available, sub: decoders?.installing ? t('decoder.downloading') : t('decoder.notInstalled') }
  })

  async function loadAll(): Promise<void> {
    await Promise.all([refreshEngines(), ttsVoices().then(setVoices), refreshDecoders()])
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
          // One row is the whole zone, loading or loaded — a filled skeleton
          // would claim room the row never takes.
          <AdaptiveGridSkeleton
            rowHeight={TTS_ROW_PX}
            min={1}
            max={1}
            className="ui-group"
            itemClassName="ui-data-row is-skeleton"
          />
        ) : (
          <div className="ui-group">
            <DataRow
              label={<strong>{t('decoder.label')}</strong>}
              value={decoderRows.find(d => d.value === decoders.selected)?.label ?? decoders.selected}
              hint={decoders.decoders.find(d => d.id === decoders.selected)?.detail}
              trailing={
                <Dropdown
                  size="sm"
                  value={decoders.selected}
                  items={decoderRows}
                  onValueChange={(v) => { void pickDecoder(v) }}
                />
              }
            />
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
            rowHeight={TTS_ROW_PX}
            staggerMs={35}
            // Splits the room with the voice zone below, which loads on the
            // same read.
            share={2}
            className="ui-group"
            itemClassName="ui-data-row is-skeleton"
          />
        ) : allEngines.length === 0 ? (
          <EmptyState
            variant="empty"
            title={t('engines.emptyTitle')}
            hint={t('engines.emptyHint')}
          />
        ) : (
          <div className="ui-group">
            {allEngines.map((e) => {
              const isActive = e.id === activeEngine
              return (
                <DataRow
                  key={e.id}
                  label={
                    <>
                      <strong>{e.displayName}</strong> <code style={{ opacity: 0.6 }}>{e.id}</code>
                    </>
                  }
                  // The stream a row carries is its own, so the list says which
                  // engines stream (and at what shape) without opening each one.
                  value={`${e.url ?? t('engines.builtinNoUrl')}${e.voice ? ` · voice: ${e.voice}` : ''}${
                    e.stream ? ` · stream: ${e.stream} ${e.rate ?? 24000}Hz/${e.channels ?? 1}ch` : ''
                  }`}
                  trailing={
                    <>
                      {isActive ? (
                        <Badge variant="success">{t('panel.activeTag')}</Badge>
                      ) : (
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
                    </>
                  }
                />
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
