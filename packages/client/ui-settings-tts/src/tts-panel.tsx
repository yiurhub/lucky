// TTS panel — the engines a character can speak through (each carrying the
// request body template it posts) and the voice registry those voices come
// from. Which voice an engine speaks with is the registry's business, not this
// form's; the provider's request shape is the backend's, so nothing here posts
// a body.

import { useEffect, useState } from 'react'
import {
  DataRow,
  Button,
  EmptyState,
  Badge,
  Dropdown,
  AdaptiveGridSkeleton,
  type DropdownItem,
} from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import css from './tts-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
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

/** How the two decoders read in the picker. `wasm` is the built-in default;
 *  `ffmpeg` has to be downloaded before the backend will accept it. */
const DECODER_ITEMS: DropdownItem<'wasm' | 'ffmpeg'>[] = [
  { value: 'wasm', label: 'JS/WASM（默认）' },
  { value: 'ffmpeg', label: 'FFmpeg' },
]

/** How often the console re-reads the decoder while an install runs. */
const DECODER_POLL_MS = 1500

const m = makeScoped(css)

export function TtsPanel(): React.JSX.Element {
  const [activeEngine, setActiveEngine] = useState<string>('')
  // Engine list doubles as the load flag — null until the first read lands,
  // so the skeleton branch below is reachable (an empty list means "none
  // configured", which is a different, later state).
  const [allEngines, setAllEngines] = useState<EnginesInfo['engines'] | null>(null)
  const [providers, setProviders] = useState<TtsProviderInfo[]>([])
  const [voices, setVoices] = useState<TtsVoices>({})
  // Decoder row — null until the first read lands, like the engine list.
  const [decoders, setDecoders] = useState<TtsDecoders | null>(null)
  // Engine-modal target — null = create, otherwise edit. Engine identity is
  // (providerId, modelId); the modal pre-fills displayName + url + preset.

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
  const decoderRows = DECODER_ITEMS.map((it) => {
    const available = decoders?.decoders.find(d => d.id === it.value)?.available ?? it.value === 'wasm'
    if (available) return { ...it, available }
    return { ...it, available, sub: decoders?.installing ? '下载中…' : '未安装' }
  })

  useEffect(() => {
    void Promise.all([refreshEngines(), ttsVoices().then(setVoices), refreshDecoders()]).catch(() => {
      setAllEngines([])
    })
  }, [])

  // The install runs in the backend, so the read route is the progress bar:
  // poll while it is in flight, and let the unmount (or the flag going false)
  // clear the interval.
  useEffect(() => {
    if (!decoders?.installing) return
    const timer = setInterval(() => { void refreshDecoders() }, DECODER_POLL_MS)
    return () => { clearInterval(timer) }
  }, [decoders?.installing])

  async function refreshDecoders(): Promise<void> {
    setDecoders(await ttsDecoders())
  }

  /** Pick a decoder. The backend refuses one this machine cannot run, so
   *  picking an uninstalled decoder is its download instead — the item is
   *  where the affordance lives, and selecting it is what the user meant. */
  async function pickDecoder(id: 'wasm' | 'ffmpeg'): Promise<void> {
    if (!decoderRows.find(d => d.value === id)?.available) {
      if (decoders?.installing) {
        bus.emit('ui:toast', { text: 'FFmpeg 正在下载安装…', durationMs: 2500 })
      } else {
        await installFFmpeg()
      }
      return
    }
    try {
      const r = await setTtsDecoder(id)
      if (!r.ok) {
        bus.emit('ui:toast', { text: `切换解码器失败: ${r.error}`, durationMs: 3000 })
        return
      }
      await refreshDecoders()
    } catch (e) {
      bus.emit('ui:toast', { text: `切换解码器失败: ${errorMessage(e)}`, durationMs: 4000 })
    }
  }

  /** Start the ffmpeg download; the poll above picks the flag up. */
  async function installFFmpeg(): Promise<void> {
    try {
      const r = await installFfmpeg()
      if (!r.ok) {
        bus.emit('ui:toast', { text: `安装 FFmpeg 失败: ${r.error}`, durationMs: 4000 })
        return
      }
      await refreshDecoders()
      bus.emit('ui:toast', { text: '正在下载安装 FFmpeg…', durationMs: 3000 })
    } catch (e) {
      bus.emit('ui:toast', { text: `安装 FFmpeg 失败: ${errorMessage(e)}`, durationMs: 4000 })
    }
  }

  async function deleteEngine(providerId: string, modelId: string): Promise<void> {
    try {
      const r = await deleteTtsEngine(providerId, modelId)
      if (!r.ok) {
        bus.emit('ui:toast', { text: `删除 engine 失败: ${r.error}`, durationMs: 3000 })
        return
      }
      await refreshEngines()
    } catch (e) {
      bus.emit('ui:toast', { text: `删除 engine 失败: ${errorMessage(e)}`, durationMs: 4000 })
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
        bus.emit('ui:toast', { text: `切换失败: ${r.error}`, durationMs: 3000 })
        return
      }
      await refreshEngines()
      bus.emit('ui:toast', { text: `已切换到 ${e.displayName}`, durationMs: 2000 })
    } catch (e) {
      bus.emit('ui:toast', { text: `切换失败: ${errorMessage(e)}`, durationMs: 4000 })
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
        bus.emit('ui:toast', { text: `切换音色失败: ${r.error}`, durationMs: 3000 })
        return
      }
      await refreshEngines()
    } catch (err) {
      bus.emit('ui:toast', { text: `切换音色失败: ${errorMessage(err)}`, durationMs: 4000 })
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
      const message = r.error ?? '未知错误'
      bus.emit('ui:toast', { text: `音色写入失败: ${message}`, durationMs: 3000 })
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
            <h3>语音</h3>
            <span className="panel-page-sub">解码器 · TTS 引擎 · 音色库</span>
          </div>
        </header>
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">解码器</span>
          <span className="skills-zone-meta">
            流式播放把 provider 的压缩音频解成 PCM 用的解码器 · FFmpeg 未安装时选中它即开始下载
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
              label={<strong>解码器</strong>}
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
          <span className="skills-zone-eyebrow">TTS ENGINES</span>
          <span className="skills-zone-meta">
            每个 engine = provider 里一个 input:['tts'] 的 model · 角色的 ttsEngine 未指定时用当前 active
            · 删除 active engine 时 backend 自动回退 primary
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
            title="还没有 engine"
            hint="engine = provider 里一个 input:['tts'] 的 model — 到 Providers 页把它加到某个 provider 上（预设与流式也在那里）"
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
                  value={`${e.url ?? '(内置 · 无 URL)'}${e.voice ? ` · voice: ${e.voice}` : ''}${
                    e.stream ? ` · stream: ${e.stream} ${e.rate ?? 24000}Hz/${e.channels ?? 1}ch` : ''
                  }`}
                  trailing={
                    <>
                      {isActive ? (
                        <Badge variant="success">active</Badge>
                      ) : (
                        <Button
                          variant="ghost"
                          iconOnly
                          aria-label="切换"
                          title="切换"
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
                        aria-label="删除"
                        title="删除"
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
