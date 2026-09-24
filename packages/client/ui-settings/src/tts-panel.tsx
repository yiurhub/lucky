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
  TextInput,
  Dropdown,
  Field,
  AdaptiveGridSkeleton,
  ChannelStrip,
  type DropdownItem,
} from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import {
  addTtsVoice,
  createTtsEngine,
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

/** How one engine synthesizes: the empty value is whole-file playback (the
 *  behaviour every engine had before the field existed), `pcm` is a provider
 *  that answers raw PCM itself, `transcode` is the server decoding a
 *  compressed answer into PCM. */
const STREAM_MODES: Array<{ value: '' | 'pcm' | 'transcode'; label: string; sub: string }> = [
  { value: '', label: '关', sub: '整段播放' },
  { value: 'pcm', label: 'PCM', sub: 'provider 直出 PCM' },
  { value: 'transcode', label: '转码', sub: '服务端解码' },
]

/** How the two decoders read in the picker. `wasm` is the built-in default;
 *  `ffmpeg` has to be downloaded before the backend will accept it. */
const DECODER_ITEMS: DropdownItem<'wasm' | 'ffmpeg'>[] = [
  { value: 'wasm', label: 'JS/WASM（默认）' },
  { value: 'ffmpeg', label: 'FFmpeg' },
]

/** How often the console re-reads the decoder while an install runs. */
const DECODER_POLL_MS = 1500

/** The preset editor's text as the object the backend stores: `undefined` for
 *  empty (no preset, so the flat body goes out), `null` for text that is not a
 *  JSON object — the form refuses that rather than posting something the
 *  provider cannot read. */
function parsePreset(text: string): Record<string, unknown> | undefined | null {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const value = JSON.parse(trimmed) as unknown
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

export function TtsPanel(): React.JSX.Element {
  const [showEngine, setShowEngine] = useState(false)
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
  const [editingEngine, setEditingEngine] = useState<TtsEngine | null>(null)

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
      bus.emit('ui:toast', { text: `音色写入失败: ${r.error}`, durationMs: 3000 })
      return
    }
    setVoices(v => ({ ...v, [providerId]: r.data.voices }))
  }

  return (
    <>
      {/* One flat page — three titled zones (decoder / engines / voice
          registry) in a single panel-page flow, one spacing cadence. No
          page-level header: each zone's title row IS the heading, with its add
          action at the right edge. */}
      <section className="panel-page">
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
                  compact
                  value={decoders.selected}
                  items={decoderRows}
                  onChange={(v) => { void pickDecoder(v) }}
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
          <Button variant="primary" onClick={() => { setShowEngine(true) }} disabled={providers.length === 0}>
            + 新建 engine
          </Button>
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
          <EmptyState variant="empty" title="还没有 engine" hint="点击 TTS ENGINES 区头右侧「+」添加一个" />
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
                  onClick={() => { setEditingEngine(e) }}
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

      <EngineModal
        open={showEngine || editingEngine !== null}
        providers={providers}
        {...(editingEngine ? { editing: editingEngine } : {})}
        activeEngineId={activeEngine}
        onClose={() => {
          setShowEngine(false)
          setEditingEngine(null)
        }}
        onSaved={async () => {
          await refreshEngines()
        }}
      />
    </>
  )
}

/** "Create TTS Engine" modal — "Patch Bay / Console" redesign.
 *  Two-column layout: editable form (Provider / Model / Display name / URL /
 *  Voice channel strips, then the request body editor) on the left, sticky
 *  live preview on the right. Provider picker uses the common <Dropdown>
 *  primitive. */
function EngineModal({
  open,
  providers,
  editing,
  activeEngineId,
  onClose,
  onSaved,
}: {
  open: boolean
  providers: TtsProviderInfo[]
  /** When set, modal opens in edit mode — Provider / Model ID are read-only
   *  chips and submit patches the existing engine via the engines route.
   *  When null, modal is in create mode. */
  editing?: TtsEngine
  /** Current `defaults.tts.primary` — used to seed the activate toggle
   *  sensibly when editing (true if the edited engine is already active,
   *  false otherwise). */
  activeEngineId?: string
  onClose: () => void
  onSaved: () => Promise<void> | void
}): React.JSX.Element | null {
  const isEdit = !!editing
  const [providerId, setProviderId] = useState<string>('')
  const [modelId, setModelId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [url, setUrl] = useState('')
  // The engine's preset, edited as JSON text: the request body it posts, with
  // `:text` / `:voice` / `:speed` / `:volume` / `:pitch` filled in at synthesis
  // time. Empty means the flat body every provider that takes one understands.
  const [preset, setPreset] = useState('')
  // Streaming synthesis — the mode, plus the PCM shape it decodes to. Both
  // numbers are seeded with the value the backend would use anyway (24000 /
  // mono), so an engine that names neither shows what it actually streams.
  const [stream, setStream] = useState<'' | 'pcm' | 'transcode'>('')
  const [rate, setRate] = useState('24000')
  const [channels, setChannels] = useState('1')
  // One window, two views: the engine form, and the request body it posts.
  // The header's back button is the router's edge — never a second modal.
  const [view, setView] = useState<'engine' | 'preset'>('engine')

  const providerValid = providerId.trim().length > 0
  const modelValid = /^[a-zA-Z0-9._-]+$/.test(modelId.trim())
  const nameValid = displayName.trim().length > 0
  const urlValid = /^https?:\/\/[^\s]+/.test(url.trim())
  // URL is optional for engines that have none (e.g. the built-in
  // `edge` engine). Detect at form-seed time: if the row's stored
  // url is empty, the field is read-only and excluded from submit.
  const urlRequired = !(isEdit && !editing.url)
  const presetState = parsePreset(preset)
  // A streaming engine carries the shape of the PCM it yields, so the mode is
  // only complete with both numbers: empty while streaming is off.
  const rateValid = /^[1-9]\d*$/.test(rate.trim())
  const channelsValid = /^[1-9]\d*$/.test(channels.trim())
  const streamStatus: 'empty' | 'ok' | 'err' = stream
    ? rateValid && channelsValid ? 'ok' : 'err'
    : 'empty'
  const canSubmit =
    (isEdit ? nameValid && (!urlRequired || urlValid) : providerValid && modelValid && nameValid && urlValid)
    && presetState !== null
    && (stream === '' || (rateValid && channelsValid))
  const engineId = providerId && modelId ? `${providerId.trim()}/${modelId.trim()}` : (editing?.id ?? '')
  const urlStatus: 'empty' | 'ok' | 'err' = url ? (urlValid ? 'ok' : 'err') : urlRequired ? 'empty' : 'ok'
  // The preset is one optional request body, not a step in the sequence the
  // strips above are: it folds, and its pill reports the same readiness.
  const presetStatus: 'empty' | 'ok' | 'err' = presetState === null ? 'err' : preset.trim() ? 'ok' : 'empty'
  const presetFields = presetState && typeof presetState === 'object' ? Object.keys(presetState).length : 0

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      if (!canSubmit) throw new Error('请补全字段')
      if (isEdit) {
        // Omit `url` from the patch when the engine has no url (edge).
        // The backend's UpdateEngineSchema treats it as optional and
        // only writes it when present, so passing `""` would 400 on
        // the URL validator.
        // `voice` is deliberately absent: the voice library owns which voice
        // the engine speaks with, and an omitted field leaves it alone.
        const body: {
          displayName: string
          url?: string
          preset?: Record<string, unknown>
          stream?: 'pcm' | 'transcode' | ''
          rate?: number
          channels?: number
        } = {
          displayName: displayName.trim(),
          // An empty editor clears the engine's template rather than leaving
          // the old one in place — the field is the whole truth about it.
          preset: presetState ?? {},
          // Same rule as `voice`: the editor is the whole truth about the
          // mode, so turning it off travels as the empty patch that clears it.
          stream,
        }
        if (urlRequired) body.url = url.trim()
        if (stream) {
          body.rate = Number(rate.trim())
          body.channels = Number(channels.trim())
        }
        const r = await updateTtsEngine(editing.providerId, editing.modelId, body)
        if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      } else {
        const r = await createTtsEngine({
          providerId: providerId.trim(),
          modelId: modelId.trim(),
          displayName: displayName.trim(),
          url: url.trim(),
          ...(presetState ? { preset: presetState } : {}),
          // Absent means whole-file playback — only a streaming engine names
          // the mode and the PCM shape it yields.
          ...(stream ? { stream, rate: Number(rate.trim()), channels: Number(channels.trim()) } : {}),
        })
        if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      }
      await onSaved()
    },
    onComplete: onClose,
  })

  // Re-seed the form on open OR a meaningful change in the editing
  // target. Stable scalar deps only — `providers` (object ref) and
  // `activeEngineId` (string) both change mid-save when
  // refreshEngines() swaps the parent state, and a re-fire then
  // calls reset(true) which clobbers phase from 'saving' to 'idle'.
  // `activeEngineId` is read fresh whenever `open` flips back to
  // true, so dropping it from deps is safe.
  useEffect(() => {
    if (!open) return
    if (editing) {
      setProviderId(editing.providerId)
      setModelId(editing.modelId)
      setDisplayName(editing.displayName)
      setUrl(editing.url ?? '')
      setPreset(editing.preset ? JSON.stringify(editing.preset, null, 2) : '')
      setStream(editing.stream ?? '')
      setRate(String(editing.rate ?? 24000))
      setChannels(String(editing.channels ?? 1))
    } else {
      setProviderId(providers[0]?.id ?? '')
      setModelId('')
      setDisplayName('')
      setUrl('')
      setPreset('')
      setStream('')
      setRate('24000')
      setChannels('1')
    }
    setView('engine')
    reset(true)
  }, [open, editing?.providerId, editing?.modelId, providers[0]?.id, reset])

  if (!open) return null
  const idleLabel = isEdit ? '保存' : '创建'
  return (
    <FormModal
      open
      size="lg"
      noEnterSubmit
      onClose={onClose}
      phase={phase}
      error={error}
      submit={() => void submit()}
      idleLabel={idleLabel}
      hint={idleLabel}
      idleHint={view === 'preset' ? '改完点标题左边的返回' : `点击右下「${idleLabel}」以提交`}
      readOnly={view === 'preset'}
      title={
        view === 'preset' ? (
          <span className="preset-window-head">
            <button
              type="button"
              className="fm-close preset-back"
              onClick={() => { setView('engine') }}
              aria-label="返回"
            >
              <Icon name="arrow-left" size={16} />
            </button>
            <span>预设 — 请求体模板</span>
          </span>
        ) : isEdit ? (
          `编辑 ${editing.providerId}/${editing.modelId}`
        ) : (
          '创建 TTS Engine'
        )
      }
    >
      {view === 'preset' ? (
        <div className="editor-frame">
          <div className="editor-frame-head">
            <span className="editor-frame-title">JSON</span>
            <span className="editor-frame-meta">
              {presetStatus === 'err' ? (
                <span className="editor-frame-error">✕ 必须是 JSON 对象</span>
              ) : (
                <span className="editor-frame-ok">✓ JSON 合法</span>
              )}
              <span className="editor-frame-stats">
                {preset.split('\n').length} 行 · {preset.length} 字符
              </span>
            </span>
          </div>
          <CodeEditor id="tts-engine-preset" language="json" value={preset} onChange={setPreset} height="420px" />
          <p className="editor-frame-hint">
            发给 provider 的请求体模板。backend 在请求时会替换 <code>:text</code> / <code>:voice</code> /{' '}
            <code>:speed</code> / <code>:volume</code> / <code>:pitch</code>，其他字段作为静态默认值发给
            provider；留空则发平铺的 <code>{'{ text, voice, … }'}</code>。
          </p>
        </div>
      ) : (
        <div className="tce-layout">
          <div className="tce-edit">
            <div className="tce-strips">
              <ChannelStrip
                index="01"
                label="Provider"
                hint={isEdit ? 'engine 身份的一部分 · 不可修改' : '从已注册的 provider 选一个, 或直接输入自定义 id'}
                status={providerValid ? 'ok' : 'empty'}
              >
                <Dropdown
                  block
                  value={providerId}
                  onChange={setProviderId}
                  placeholder="minimax / openai / custom-..."
                  disabled={isEdit || (providers.length === 0 && !providerId)}
                  items={providers.map(p => ({
                    value: p.id,
                    label: p.id,
                    sub: p.baseUrl,
                  }))}
                />
              </ChannelStrip>

              <ChannelStrip
                index="02"
                label="Model ID"
                hint={isEdit ? 'engine 身份的一部分 · 不可修改' : 'letters / digits / . _ - only (即 engine id 的后缀)'}
                status={modelId ? (modelValid ? 'ok' : 'err') : 'empty'}
              >
                <TextInput
                  value={modelId}
                  placeholder="speech-02-hd"
                  onChange={setModelId}
                  className="is-mono"
                  disabled={isEdit}
                />
              </ChannelStrip>

              <ChannelStrip
                index="03"
                label="显示名称"
                hint="音色库 / 列表里看到的标签"
                status={nameValid ? 'ok' : 'empty'}
              >
                <TextInput value={displayName} placeholder="MiniMax Speech HD" onChange={setDisplayName} />
              </ChannelStrip>

              <ChannelStrip
                index="04"
                label="URL"
                hint={
                  urlRequired ? 'provider 的 TTS 接口地址 (POST, http/https)' : '本 engine 由后端内置, 不需要 URL (edge)'
                }
                status={urlStatus}
              >
                <TextInput
                  value={url}
                  placeholder={urlRequired ? 'https://api.example.com/v1/tts' : '（内置 engine, 无 URL）'}
                  onChange={setUrl}
                  className="is-mono"
                  disabled={!urlRequired}
                />
              </ChannelStrip>

              <ChannelStrip
                index="05"
                label="流式"
                hint={
                  stream === 'pcm'
                    ? 'provider 自己返回原始 PCM —— 边合成边播'
                    : stream === 'transcode'
                      ? 'provider 返回压缩音频 · 服务端装了 ffmpeg 才边解码边播，否则仍整段播放'
                      : '整段合成完成后一次播放 —— 现在的行为'
                }
                status={streamStatus}
              >
                <Dropdown block value={stream} onChange={setStream} items={STREAM_MODES} />
                {stream ? (
                  <div className="tce-model-row" style={{ marginTop: 8 }}>
                    <Field label="采样率 Hz" hint="PCM 采样率，默认 24000">
                      <TextInput value={rate} placeholder="24000" className="is-mono" onChange={setRate} />
                    </Field>
                    <Field label="声道" hint="默认 1（单声道）">
                      <TextInput value={channels} placeholder="1" className="is-mono" onChange={setChannels} />
                    </Field>
                  </div>
                ) : null}
              </ChannelStrip>

              <div className="tce-strip">
                {/* The rail stays as the gutter the strips above share. It holds
                    nothing: this row is not a step in their sequence. */}
                <div className="tce-strip-rail" aria-hidden>
                  <span className="tce-strip-rail-index">06</span>
                </div>
                <div className="tce-strip-body">
                  <button
                    type="button"
                    className="tce-strip-head is-toggle"
                    onClick={() => { setView('preset') }}
                  >
                    <span className="tce-strip-label">预设</span>
                    <span className="tce-strip-head-right">
                      <span className={`tce-strip-pill${presetStatus === 'empty' ? '' : ` is-${presetStatus}`}`}>
                        <span className="tce-strip-pill-dot" aria-hidden />
                        {presetStatus === 'ok' ? 'READY' : presetStatus === 'err' ? 'INVALID' : 'PENDING'}
                      </span>
                      <Icon name="chevron-right" size={12} className="tce-strip-chevron" />
                    </span>
                  </button>
                  <p className="tce-strip-hint">
                    {presetStatus === 'empty'
                      ? '未设置 —— 打开填写发给 provider 的请求体，留空则发平铺的 { text, voice, … }'
                      : presetStatus === 'err'
                        ? '不是合法的 JSON 对象 —— 打开修好，否则发出去的东西 provider 读不了'
                        : `已设置 ${presetFields} 个字段 —— 打开编辑`}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <aside className="tce-preview">
            <div className="tce-preview-head">
              <span className="tce-preview-eyebrow">LIVE PREVIEW</span>
              <span className="tce-preview-led">
                <span className={`tce-preview-led-dot ${canSubmit ? 'is-on' : ''}`} />
                <span className="tce-preview-led-label">{canSubmit ? 'READY' : 'STANDBY'}</span>
              </span>
            </div>

            <div className="tce-preview-block">
              <span className="tce-preview-label">ENGINE ID</span>
              {engineId ? (
                <code className="tce-preview-id-val">{engineId}</code>
              ) : (
                <span className="tce-preview-id-empty">provider / model-id</span>
              )}
            </div>

            <div className="tce-preview-block">
              <span className="tce-preview-label">DISPLAY NAME</span>
              <span className="tce-preview-val">
                {displayName.trim() || <span className="tce-preview-empty">（填写后显示）</span>}
              </span>
            </div>

            <div className={`tce-preview-block is-${urlStatus}`}>
              <span className="tce-preview-label">ENDPOINT</span>
              <span className="tce-preview-val tce-preview-val-mono">
                {url.trim() || <span className="tce-preview-empty">https://…</span>}
              </span>
            </div>

            <div className="tce-preview-block">
              <span className="tce-preview-label">ACTIVATE</span>
              <span className="tce-preview-val">
                {isEdit && editing.id === activeEngineId ? '当前默认 engine' : '保存后用列表「切换」激活'}
              </span>
            </div>
          </aside>
        </div>
      )}
    </FormModal>
  )
}
