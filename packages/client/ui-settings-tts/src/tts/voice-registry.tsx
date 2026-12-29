// Voice registry card — grouped by PROVIDER (not engine / model).
//
// The registry is the backend's (`~/.lucky/config.json`, `defaults.tts.voices`)
// keyed by provider id — adding or editing a voice always means picking a
// provider. The filter chips show only providers that have at least
// one TTS engine configured, and the add form is scoped to whichever
// provider the user is currently looking at.

import { useEffect, useMemo, useState } from 'react'
import { Button, Modal, EmptyState, Field, TextInput, AdaptiveGridSkeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import type { TtsEngine, TtsProviderInfo, TtsVoice, TtsVoices } from '@lucky/client-runtime/apis/tts.js'
// Voice-card skeleton row pitch — the `.voice-card.is-skeleton` pill height
// plus the grid gap, so the placeholder reserves the rows the real pills will
// occupy.
const VOICE_ROW_PX = 73

/** Editing a field after a failed save returns the modal to its idle state. */
function editClearsError(
  phase: string,
  reset: () => void,
): (setter: (value: string) => void) => (value: string) => void {
  return setter => (value) => {
    if (phase === 'error') reset()
    setter(value)
  }
}

/** The provider an engine id belongs to — `edge`, or the head of
 *  `<providerId>/<modelId>`. */
function providerFromEngine(engineId: string): string {
  const i = engineId.indexOf('/')
  return i > 0 ? engineId.slice(0, i) : engineId
}

interface Props {
  activeEngine: string
  /** The engine the console speaks through, by id — the card this library
   *  lights and the select action are this engine's voice.
   *  null until the first engines read lands — the voice library has no
   *  provider to scope itself to before that, so it must not claim to be
   *  empty while it is still loading. */
  allEngines: TtsEngine[] | null
  providers: TtsProviderInfo[]
  voices: TtsVoices
  onAdd: (providerId: string, voice: TtsVoice) => Promise<void>
  onRemove: (providerId: string, voiceId: string) => Promise<void>
  onUpdate: (providerId: string, voiceId: string, next: TtsVoice) => Promise<void>
  onSelect: (voiceId: string) => Promise<void>
}

export function VoiceRegistryCard({
  activeEngine,
  allEngines,
  providers,
  voices: allVoices,
  onAdd,
  onRemove,
  onUpdate,
  onSelect,
}: Props): React.JSX.Element {
  // Default the filter to the active engine's provider; fall back to
  // the first TTS provider so a chip is always selected.
  const [providerFilter, setProviderFilter] = useState<string>(() => providerFromEngine(activeEngine))
  useEffect(() => {
    setProviderFilter(providerFromEngine(activeEngine))
  }, [activeEngine])

  // Distinct TTS providers with at least one configured TTS engine.
  const ttsProviders = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const e of allEngines ?? []) {
      if (!seen.has(e.providerId)) {
        seen.add(e.providerId)
        out.push(e.providerId)
      }
    }
    return out
  }, [allEngines])

  // If the filter points at a provider whose engines all disappeared
  // (e.g. the only engine was deleted), fall back to the first
  // available provider.
  const activeProvider = ttsProviders.includes(providerFilter) ? providerFilter : (ttsProviders[0] ?? '')

  // The add modal's channel list: the providers something speaks through, not
  // the provider store's rows — `edge` is a built-in engine with no row of its
  // own, and a store-filtered list would leave it nowhere to add a voice. The
  // store only enriches each row's second line.
  const providerRows = useMemo(
    () => ttsProviders.map(id => ({ id, baseUrl: providers.find(p => p.id === id)?.baseUrl ?? '' })),
    [ttsProviders, providers],
  )

  const voices = allVoices[activeProvider] ?? []
  const [showAdd, setShowAdd] = useState(false)
  const [editing, setEditing] = useState<{ providerId: string; voice: TtsVoice } | null>(null)

  // Which voice the engine speaks with, and whether this list is the one it
  // draws from at all: a voice id only means anything on its own provider, so
  // the lit card and the select action exist only while the engine's provider
  // is on screen. The engine names none → resolution takes the list's first.
  // The mark is the card's own lit state; nothing is added to its face.
  const engine = (allEngines ?? []).find(e => e.id === activeEngine)
  const selectable = !!engine && providerFromEngine(activeEngine) === activeProvider
  const currentId = selectable ? (engine.voice || voices.at(0)?.id || '') : ''

  return (
    // Flat zone (no own <section> — the TTS page hosts all three zones in
    // one panel-page flow so spacing follows one cadence): zone head +
    // filter + voice grid.
    <>
      <div className="skills-zone-head">
        <span className="skills-zone-eyebrow">音色库</span>
        <span className="skills-zone-meta">
          按服务商管理 · 写入 config.json 的 defaults.tts.voices · 当前：{activeProvider || '—'}
        </span>
        <Button variant="primary" onClick={() => { setShowAdd(true) }} disabled={!activeProvider}>
          + 添加音色
        </Button>
      </div>
      {allEngines === null ? (
        <AdaptiveGridSkeleton rowHeight={VOICE_ROW_PX} className="voice-grid" itemClassName="voice-card is-skeleton" />
      ) : (
        <>
          <div className="engine-filter">
            <span className="engine-filter-label">按服务商筛选</span>
            <div className="engine-filter-chips">
              {ttsProviders.map((pid) => {
                const active = pid === activeProvider
                const count = (allVoices[pid] ?? []).length
                return (
                  <button
                    key={pid}
                    type="button"
                    className={`engine-chip${active ? ' active' : ''}`}
                    onClick={() => { setProviderFilter(pid) }}
                    title={pid}
                  >
                    <span className="engine-chip-name">{pid}</span>
                    <span className="engine-chip-count">{count}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {voices.length === 0 ? (
            <EmptyState variant="empty" title="该服务商还没有音色" hint="点击音色库区头右侧「+ 添加音色」新增一条" />
          ) : (
            <div className="voice-grid" data-stagger>
              {voices.map((v, i) => (
                <div
                  key={v.id}
                  className={`voice-card is-voice${selectable && v.id === currentId ? ' is-current' : ''}`}
                  title={selectable && v.id === currentId ? '当前引擎正在用这个音色说话' : undefined}
                  style={{ '--i': i } as React.CSSProperties}
                  role="button"
                  tabIndex={0}
                  onClick={() => { setEditing({ providerId: activeProvider, voice: v }) }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setEditing({ providerId: activeProvider, voice: v })
                    }
                  }}
                >
                  <div className="voice-card-body">
                    <div className="voice-card-name">{v.name}</div>
                    <div className="voice-card-id">
                      <code>{v.id}</code>
                    </div>
                    {v.description ? <div className="voice-card-desc">{v.description}</div> : null}
                  </div>
                  {/* The switch's own slot answers which voice the engine
                      speaks with: a check where it already is, the switch
                      wherever it could be. */}
                  <div className="voice-card-actions">
                    {selectable ? (
                      v.id === currentId ? (
                        <span className="voice-card-picked" title="当前引擎正在用这个音色说话">
                          <Icon name="heart" size={12} />
                        </span>
                      ) : (
                        <Button
                          variant="ghost"
                          aria-label="切换"
                          title="设为当前音色"
                          onClick={(e) => {
                            e.stopPropagation()
                            void onSelect(v.id)
                          }}
                        >
                          <Icon name="arrow-up-right" size={12} />
                        </Button>
                      )
                    ) : null}
                    <Button
                      variant="ghost"
                      iconOnly
                      className="list-del"
                      aria-label="删除"
                      title="删除"
                      onClick={(e) => {
                        e.stopPropagation()
                        // writeVoice already surfaced the failure as a toast.
                        void onRemove(activeProvider, v.id).catch(() => undefined)
                      }}
                    >
                      <Icon name="trash" size={14} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <AddVoiceModal
        open={showAdd}
        providers={providerRows}
        allEngines={allEngines ?? []}
        defaultProvider={activeProvider}
        onClose={() => { setShowAdd(false) }}
        onSubmit={async (providerId, voice) => {
          await onAdd(providerId, voice)
        }}
      />
      <EditVoiceModal
        open={!!editing}
        providerId={editing?.providerId ?? ''}
        initial={editing?.voice ?? null}
        onClose={() => { setEditing(null) }}
        onSubmit={async (voice) => {
          if (!editing) return
          await onUpdate(editing.providerId, editing.voice.id, voice)
        }}
      />
    </>
  )
}

interface AddVoiceModalProps {
  open: boolean
  providers: TtsProviderInfo[]
  allEngines: TtsEngine[]
  defaultProvider: string
  onClose: () => void
  onSubmit: (providerId: string, voice: TtsVoice) => Promise<void>
}

/** "Studio Monitor" add-voice modal. The user picks a provider; the
 *  selected provider is what `voicesFor` / `customVoices` key on,
 *  so the write lands in the right place. Engines belonging to the
 *  chosen provider are listed under the provider channel so the
 *  user can see which models will be available. */
export function AddVoiceModal({
  open,
  providers,
  allEngines,
  defaultProvider,
  onClose,
  onSubmit,
}: AddVoiceModalProps): React.JSX.Element | null {
  const [providerId, setProviderId] = useState<string>(defaultProvider)
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  const canSubmit = providerId.trim().length > 0 && id.trim().length > 0 && name.trim().length > 0

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      await onSubmit(providerId.trim(), {
        id: id.trim(),
        name: name.trim(),
        description: description.trim(),
      })
    },
    onComplete: onClose,
  })

  useEffect(() => {
    if (open) {
      setProviderId(defaultProvider)
      setId('')
      setName('')
      setDescription('')
      // force=true opts out of the hook's saving/success guard so
      // a reopen clears the residual success phase.
      reset(true)
    }
  }, [open, defaultProvider, reset])

  const edit = editClearsError(phase, reset)

  const meterBars = Array.from({ length: 20 }, (_, i) => {
    const seed = (id.length ? id.charCodeAt(i % id.length) : 0) + i * 7
    return 30 + ((seed * 37) % 70)
  })
  const previewReady = id.trim().length > 0 && name.trim().length > 0

  const confirmLabel =
    phase === 'saving' ? (
      '添加中…'
    ) : phase === 'success' ? (
      <>
        <Icon name="check" size={14} /> 已添加
      </>
    ) : phase === 'error' ? (
      <>
        <Icon name="alert-triangle" size={14} /> 再试一次
      </>
    ) : (
      '添加到音色库'
    )

  if (!open) return null
  return (
    <>
      <Modal
        open
        size="lg"
        shellClassName="voice-modal"
        noEnterSubmit
        dataPhase={phase}
        error={phase === 'error'}
        confirmLoading={phase === 'saving'}
        confirmDisabled={!canSubmit}
        title="01 — VOICE REGISTRY"
        confirmLabel={confirmLabel}
        confirmVariant="primary"
        onConfirm={() => {
          void submit()
        }}
        onOpenChange={onClose}
      >
        {phase === 'error' && error ? (
          <p className="fm-error" role="alert">
            <Icon name="alert-triangle" size={13} />
            <span>{error}</span>
          </p>
        ) : null}
        <div className="add-voice">
          <section className="add-voice-strip" aria-hidden>
            {meterBars.map((h, i) => (
              <span key={i} className="add-voice-bar" style={{ height: `${h}%`, animationDelay: `${i * 0.06}s` }} />
            ))}
          </section>

          <div className="add-voice-grid">
            <div className="add-voice-col add-voice-col--left">
              <div className="add-voice-eyebrow">选择通道</div>
              <h3 className="add-voice-h">服务商</h3>
              <div className="add-voice-channel-list">
                {providers.length === 0 ? (
                  <div className="add-voice-empty">暂无服务商</div>
                ) : (
                  providers.map((p) => {
                    const active = p.id === providerId
                    const engines = allEngines.filter(e => e.providerId === p.id)
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`add-voice-channel${active ? ' is-active' : ''}`}
                        onClick={() => { if (phase === 'error') reset(); setProviderId(p.id) }}
                      >
                        <span className="add-voice-channel-led" aria-hidden />
                        <span className="add-voice-channel-body">
                          <span className="add-voice-channel-name">{p.id}</span>
                          <span className="add-voice-channel-meta">{p.baseUrl || '—'}</span>
                        </span>
                        <span className="add-voice-channel-id">{engines.length} engine</span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>

            <div className="add-voice-col add-voice-col--right">
              <div className="add-voice-eyebrow">音色参数</div>
              <h3 className="add-voice-h">Voice</h3>

              <Field
                label="Voice ID"
                required
                hint="provider 侧标识；backend 在合成时把它替换到 :voice 占位符"
                htmlFor="voice-add-id"
              >
                <TextInput id="voice-add-id" value={id} placeholder="female-shaonv" onValueChange={edit(setId)} />
              </Field>
              <Field label="显示名称" required hint="音色库里看到的标签" htmlFor="voice-add-name">
                <TextInput id="voice-add-name" value={name} placeholder="少女音" onValueChange={edit(setName)} />
              </Field>
              <Field
                label="描述"
                hint="这个音色听起来什么样 —— 选择器里的第二行，选填"
                htmlFor="voice-add-desc"
              >
                <TextInput id="voice-add-desc" value={description} placeholder="温柔、偏慢的年轻女声" onValueChange={edit(setDescription)} />
              </Field>

              {/* The preview IS the list's card — same markup, same hue
                  rotation, so what is previewed is what the library renders. */}
              <div className={`add-voice-preview${previewReady ? ' is-ready' : ''}`}>
                <div className="add-voice-preview-eyebrow">预览</div>
                <div className="voice-card is-voice" style={{ '--i': 0 } as React.CSSProperties}>
                  <div className="voice-card-body">
                    <div className="voice-card-name">{name || '未命名音色'}</div>
                    <div className="voice-card-id">
                      <code>{id || 'voice-id'}</code>
                    </div>
                    {description ? <div className="voice-card-desc">{description}</div> : null}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Modal>
    </>
  )
}

interface EditVoiceModalProps {
  open: boolean
  providerId: string
  initial: TtsVoice | null
  onClose: () => void
  onSubmit: (voice: TtsVoice) => Promise<void>
}

/** Edit-voice modal — same Studio Monitor aesthetic, pre-filled from
 *  the clicked voice card. Provider id is locked (the click target
 *  owns it); id, name and description are editable. */
export function EditVoiceModal({
  open,
  providerId,
  initial,
  onClose,
  onSubmit,
}: EditVoiceModalProps): React.JSX.Element | null {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  const canSubmit = id.trim().length > 0 && name.trim().length > 0

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      await onSubmit({ id: id.trim(), name: name.trim(), description: description.trim() })
    },
    onComplete: onClose,
  })

  useEffect(() => {
    if (open) {
      setId(initial?.id ?? '')
      setName(initial?.name ?? '')
      setDescription(initial?.description ?? '')
      // force=true opts out of the hook's saving/success guard so
      // a reopen clears the residual success phase.
      reset(true)
    }
  }, [open, initial, reset])

  const edit = editClearsError(phase, reset)

  const meterBars = Array.from({ length: 20 }, (_, i) => {
    const seed = (id.length ? id.charCodeAt(i % id.length) : 0) + i * 7
    return 30 + ((seed * 37) % 70)
  })

  const confirmLabel =
    phase === 'saving' ? (
      '保存中…'
    ) : phase === 'success' ? (
      <>
        <Icon name="check" size={14} /> 已保存
      </>
    ) : phase === 'error' ? (
      <>
        <Icon name="alert-triangle" size={14} /> 再试一次
      </>
    ) : (
      '保存'
    )

  if (!open) return null
  return (
    <>
      <Modal
        open
        size="md"
        noEnterSubmit
        dataPhase={phase}
        error={phase === 'error'}
        confirmLoading={phase === 'saving'}
        confirmDisabled={!canSubmit}
        title="编辑音色"
        confirmLabel={confirmLabel}
        confirmVariant="primary"
        onConfirm={() => {
          void submit()
        }}
        onOpenChange={onClose}
      >
        {phase === 'error' && error ? (
          <p className="fm-error" role="alert">
            <Icon name="alert-triangle" size={13} />
            <span>{error}</span>
          </p>
        ) : null}
        <div className="add-voice">
          <section className="add-voice-strip" aria-hidden>
            {meterBars.map((h, i) => (
              <span key={i} className="add-voice-bar" style={{ height: `${h}%`, animationDelay: `${i * 0.06}s` }} />
            ))}
          </section>

          <div className="add-voice-col add-voice-col--form">
            <div className="add-voice-eyebrow">{providerId || '—'}</div>
            <h3 className="add-voice-h">Voice</h3>

            <Field
              label="Voice ID"
              required
              hint="provider 侧标识；backend 在合成时把它替换到 :voice 占位符"
              htmlFor="voice-edit-id"
            >
              <TextInput id="voice-edit-id" value={id} placeholder="female-shaonv" onValueChange={edit(setId)} />
            </Field>
            <Field label="显示名称" required hint="音色库里看到的标签" htmlFor="voice-edit-name">
              <TextInput id="voice-edit-name" value={name} placeholder="少女音" onValueChange={edit(setName)} />
            </Field>
            <Field
              label="描述"
              hint="这个音色听起来什么样 —— 选择器里的第二行，选填"
              htmlFor="voice-edit-desc"
            >
              <TextInput
                id="voice-edit-desc"
                value={description}
                placeholder="温柔、偏慢的年轻女声"
                onValueChange={edit(setDescription)}
              />
            </Field>

          </div>
        </div>
      </Modal>
    </>
  )
}
