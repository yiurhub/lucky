// 新增角色 / 编辑角色 — Live2D 角色档案。
// 3 步 stepper:Identity → Personality → Live2D Runtime。
// FormModal 公共组件(标题/步骤/锁/保存动画) + 紧凑卡片式 pane +
// 高级点击反应(从模型实际部位加载 + 可搜索)。

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { TextInput, ChipInput, Dropdown } from '@lucky/ui-primitives'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { Icon } from '@lucky/ui-primitives'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { createStage } from '@lucky/live2d-stage/stage.js'
import type { StageController } from '@lucky/live2d-stage/stage.js'
import { listLive2dModels } from '@lucky/client-runtime/core/api-client.js'
import { live2dModel } from '@lucky/client-runtime/apis/live2d.js'
import { createPersona, setPersonaAvatar, updatePersona } from '@lucky/client-runtime/apis/personas.js'
import { ttsEngines, ttsVoices, type TtsEngine, type TtsVoice } from '@lucky/client-runtime/apis/tts.js'
import type { ClickAction, Persona, ModelInfo } from '@lucky/contracts/types.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('persona')

interface Props {
  open: boolean
  onClose: () => void
  onCreated?: (persona: Persona) => void
  onUpdated?: (persona: Persona) => void
  editing?: Persona | null
}

const STEPS = [
  { id: 'identity', label: 'Identity', icon: 'persona' as const, hint: '名字、ID、Live2D 模型' },
  { id: 'personality', label: 'Personality', icon: 'sparkles' as const, hint: '性格描述 + 特征 + 音色 + 引擎' },
  { id: 'runtime', label: 'Live2D', icon: 'nav-models' as const, hint: '表情 / 点击反应 / 闲置动作' },
] as const
type StepId = (typeof STEPS)[number]['id']

function readExpressionCategories(p: Persona | null): Record<string, string[]> {
  if (!p) return {}
  const e = p.live2d_config?.expressions
  if (!e) return {}
  if (Array.isArray(e)) return { 默认: [...e] }
  if (typeof e === 'object') return { ...(e) }
  return {}
}
function readClickActions(p: Persona | null): Record<string, ClickAction> {
  if (!p) return {}
  const c = p.live2d_config?.clickActions
  if (!c || typeof c !== 'object') return {}
  return c
}

export function PersonaCreateModal({ open, onClose, onCreated, onUpdated, editing }: Props): React.JSX.Element | null {
  const isEdit = !!editing

  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const [character, setCharacter] = useState('')
  // The `## Voice` style block the model reads — prose, never a voice id.
  const [voice, setVoice] = useState('')
  // The engine this character speaks through; '' follows the global default.
  const [ttsEngine, setTtsEngine] = useState('')
  // The voice it is spoken with; '' follows that engine's own voice.
  const [ttsVoice, setTtsVoice] = useState('')
  const [engineList, setEngineList] = useState<TtsEngine[]>([])
  const [globalEngine, setGlobalEngine] = useState('')
  const [voiceList, setVoiceList] = useState<TtsVoice[]>([])
  const [traits, setTraits] = useState<string[]>([])
  const [idDirty, setIdDirty] = useState(false)
  const [live2d, setLive2d] = useState('')
  const [live2dModels, setLive2dModels] = useState<ModelInfo[]>([])
  // The avatar preview's container — at save time the preview canvas is
  // snapshotted (head close-up) and persisted as the persona's avatar.
  const avatarRef = useRef<HTMLDivElement | null>(null)
  // Resolved live2d:// URL for the hero-avatar preview — non-null only
  // when the bound model value actually resolves to a file (real path
  // input, not the "默认按 ID 查找" empty value).
  const [modelUrl, setModelUrl] = useState<string | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  // Fullscreen zoom rung (FS_STEPS index) — owned here so the side
  // rail buttons and the preview share it. Reset on open.
  const [fsLevel, setFsLevel] = useState(1)
  // Bumped on every fullscreen close — remounts the avatar preview so a
  // fresh stage re-renders the model regardless of what the overlay's
  // stage teardown did to shared PIXI state.
  const [previewCycle, setPreviewCycle] = useState(0)
  const [expressionCategories, setExpressionCategories] = useState<Record<string, string[]>>({})
  const [emotionVector, setEmotionVector] = useState<string[]>([])
  const [clickActions, setClickActions] = useState<Record<string, ClickAction>>({})
  const [idleMotionGroups, setIdleMotionGroups] = useState<string[]>([])
  const [step, setStep] = useState<StepId>('identity')

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      const missing: string[] = []
      if (name.trim().length === 0) missing.push('名字')
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)) missing.push('ID 格式')
      if (missing.length > 0) throw new Error(`必填项无效：${missing.join('、')}`)
      const live2dConfig = {
        expressions: Object.keys(expressionCategories).length > 0 ? expressionCategories : {},
        idleMotionGroups,
        clickActions,
        idleTriggerMs: 15000,
        lipSyncParam: 'ParamMouthOpenY',
      }
      const payload = {
        name: name.trim(),
        character: character.trim(),
        // An emptied field must travel as an empty string, not `undefined`: the
        // key survives JSON.stringify only when it has a value, and the server
        // merges the payload onto the stored persona — a dropped key reads as
        // "unchanged" and the cleared voice comes back.
        voice: voice.trim(),
        ttsEngine: ttsEngine.trim(),
        ttsVoice: ttsVoice.trim(),
        traits,
        live2d_model: live2d,
        emotionVector: emotionVector.length > 0 ? emotionVector : undefined,
        live2d_config: Object.keys(live2dConfig).length > 0 ? live2dConfig : undefined,
      }
      // Snapshot the Live2D head close-up from the preview canvas and
      // persist it as the persona's avatar (best-effort — no model
      // preview means no avatar, and a failed write keeps the save).
      const canvas = avatarRef.current?.querySelector('canvas')
      const avatarDataUrl = canvas?.toDataURL('image/png')
      const persistAvatar = async (personaId: string): Promise<Persona | null> => {
        if (!avatarDataUrl?.startsWith('data:image/png')) return null
        const r = await setPersonaAvatar(personaId, avatarDataUrl).catch(() => null)
        return r?.ok ? r.data.persona : null
      }
      if (isEdit) {
        const r = await updatePersona(editing.id, payload)
        if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
        return (await persistAvatar(editing.id)) ?? r.data.persona
      } else {
        const r = await createPersona({ id, ...payload })
        if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
        return (await persistAvatar(id)) ?? r.data.persona
      }
    },
    onSuccess: (p) => {
      if (isEdit) onUpdated?.(p)
      else onCreated?.(p)
    },
    onComplete: onClose,
  })

  useEffect(() => {
    if (!open) return
    reset(true)
    setStep('identity')
    if (editing) {
      setName(editing.name)
      setId(editing.id)
      setCharacter(editing.character ?? '')
      setVoice(editing.voice ?? '')
      setTtsEngine(editing.ttsEngine ?? '')
      setTtsVoice(editing.ttsVoice ?? '')
      setTraits(Array.isArray(editing.traits) ? editing.traits : [])
      setLive2d(editing.live2d_model ?? '')
      setExpressionCategories(readExpressionCategories(editing))
      setEmotionVector(Array.isArray(editing.emotionVector) ? editing.emotionVector : [])
      setClickActions(readClickActions(editing))
      setIdleMotionGroups(
        Array.isArray(editing.live2d_config?.idleMotionGroups) ? editing.live2d_config.idleMotionGroups : [],
      )
      setIdDirty(true)
    } else {
      setName('')
      setId('')
      setCharacter('')
      setVoice('')
      setTtsEngine('')
      setTtsVoice('')
      setTraits([])
      setLive2d('')
      setExpressionCategories({})
      setEmotionVector([])
      setClickActions({})
      setIdleMotionGroups([])
      setIdDirty(false)
    }
  }, [open, editing, reset])

  useEffect(() => {
    if (!open) return
    // The engines the picker offers, and which one the global default holds
    // — the label its empty row names so the user sees what applies.
    void ttsEngines()
      .then((info) => {
        setEngineList(Array.isArray(info.engines) ? info.engines : [])
        setGlobalEngine(info.active)
      })
      .catch(() => {
        setEngineList([])
        setGlobalEngine('')
      })
  }, [open])

  // The voices the picker offers: the ones the engine this character speaks
  // through offers — its own when the card names one, the global engine's
  // otherwise. Read through the same route the registry panel edits.
  const boundEngine = ttsEngine || globalEngine
  const voiceProviderId = boundEngine.includes('/') ? (boundEngine.split('/')[0] ?? '') : boundEngine
  useEffect(() => {
    if (!open || !voiceProviderId) {
      setVoiceList([])
      return
    }
    let live = true
    void ttsVoices()
      .then((all) => {
        if (live) setVoiceList(all[voiceProviderId] ?? [])
      })
      .catch(() => {
        if (live) setVoiceList([])
      })
    return () => {
      live = false
    }
  }, [open, voiceProviderId])

  useEffect(() => {
    if (!open) return
    listLive2dModels()
      .then(setLive2dModels)
      .catch(() => { setLive2dModels([]) })
  }, [open])

  // Resolve the bound model value to a live2d:// URL whenever it
  // changes — the avatar preview + fullscreen overlay key off it.
  useEffect(() => {
    if (!open) {
      setModelUrl(null)
      setFullscreen(false)
      return
    }
    // The default option carries an empty value and means "look the model up by
    // the character id" — the label's own promise, and the same fallback a saved
    // persona's resolver takes (live2d_model, else ~/.lucky/live2d/<id>/).
    const picked = live2d.trim()
    const v = picked || id.trim()
    if (!v) {
      setModelUrl(null)
      return
    }
    let cancelled = false
    // `?.` guards a stale preload (models:resolve landed in main, but a
    // running dev instance may still carry the old bridge until restart).
    // Chained on the RESULT too — a missing bridge yields undefined, and
    // `.then` on undefined would throw. A stale MAIN (no handler registered)
    // rejects the invoke — surface it instead of failing silently.
    // A missing bridge (stale preload) yields undefined, hence the optional return.
    const resolveNow = (): void => {
      void live2dModel(v)
        .then((m) => {
          if (!cancelled) setModelUrl(m?.url ?? null)
        })
        .catch(() => {
          if (!cancelled) setModelUrl(null)
        })
    }
    // A picked model resolves on the spot; an id being typed settles first, so
    // the preview isn't rebuilt once per keystroke.
    const timer = picked ? null : window.setTimeout(resolveNow, 300)
    if (timer === null) resolveNow()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [open, live2d, id])

  // Esc closes the fullscreen preview.
  function closeFullscreen(): void {
    setFullscreen(false)
    setPreviewCycle(c => c + 1)
  }
  useEffect(() => {
    if (!fullscreen) return
    // Capture phase + stopPropagation: the modal's own Esc handler
    // (window, bubble) would otherwise close the edit window too.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeFullscreen()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [fullscreen])

  const live2dItems = useMemo(
    () => [
      { value: '', label: '默认（按角色 ID 查找）' },
      ...live2dModels.map(m => ({ value: m.id, label: m.name })),
    ],
    [live2dModels],
  )

  const engineItems = useMemo(
    () => [
      { value: '', label: globalEngine ? `跟随全局 · ${globalEngine}` : '跟随全局默认' },
      ...engineList.map(e => ({ value: e.id, label: e.displayName, sub: e.id })),
    ],
    [engineList, globalEngine],
  )

  const voiceItems = useMemo(
    () => [
      {
        value: '',
        label: '跟随引擎音色',
        sub: engineList.find(e => e.id === boundEngine)?.voice ?? voiceList.at(0)?.id ?? '引擎未指定音色',
      },
      ...voiceList.map(v => ({ value: v.id, label: v.name, sub: v.description ?? v.id })),
    ],
    [voiceList, engineList, boundEngine],
  )

  useEffect(() => {
    if (isEdit || idDirty) return
    setId(asciiKebab(name))
  }, [name, idDirty, isEdit])

  if (!open) return null
  const initial = (name.trim() || id || '?').charAt(0).toUpperCase()
  const live2dLabel = live2d ? (live2dModels.find(m => m.id === live2d)?.name ?? live2d) : '默认（按 ID 查找）'
  const verb = isEdit ? '保存' : '创建'
  const currentStepIdx = STEPS.findIndex(s => s.id === step)
  const isLast = currentStepIdx === STEPS.length - 1

  function goNext(): void {
    const n = currentStepIdx + 1 < STEPS.length ? STEPS[currentStepIdx + 1] : undefined
    if (n) setStep(n.id)
  }
  function goPrev(): void {
    const p = currentStepIdx > 0 ? STEPS[currentStepIdx - 1] : undefined
    if (p) setStep(p.id)
  }

  return (
    <FormModal
      open={open}
      size="lg"
      onOpenChange={onClose}
      phase={phase}
      error={error}
      onConfirm={() => void submit()}
      onPrev={currentStepIdx > 0 ? goPrev : undefined}
      onNext={!isLast ? goNext : undefined}
      isLastStep={isLast}
      idleLabel={verb}
      savingLabel={`${verb}中…`}
      hint={verb}
      title={isEdit ? '编辑角色' : '新增角色'}
    >
      <div className={sc('psn-body')}>
        {/* Hero strip — avatar + name + tags, pinned to the top of the
            body. The FormModal stepper is hidden (steps={false}) so the
            hero doesn't get pushed below the rail. */}
        <div className={sc('psn-hero')}>
          <div className={sc(`psn-hero-avatar${modelUrl ? ' has-preview' : ''}`)}>
            <span className={sc('psn-hero-avatar-ring')} aria-hidden />
            {modelUrl ? (
              <ModelPreview
                key={previewCycle}
                url={modelUrl}
                role="avatar"
                onClick={() => {
                  setFsLevel(1)
                  setFullscreen(true)
                }}
                containerRef={avatarRef}
              />
            ) : (
              <span className={sc('psn-hero-avatar-glyph')}>{initial}</span>
            )}
          </div>
          <div className={sc('psn-hero-meta')}>
            <div className={sc('psn-hero-eyebrow')}>CHARACTER</div>
            <h2 className={sc('psn-hero-name')}>
              {name.trim() || <span className={sc('psn-hero-name-empty')}>未命名角色</span>}
            </h2>
            <div className={sc('psn-hero-tags')}>
              <span className={sc('psn-hero-tag')}>{id || '未设置 ID'}</span>
              {live2d ? <span className={sc('psn-hero-tag is-accent')}>Live2D · {live2dLabel}</span> : null}
              {traits.length > 0 ? <span className={sc('psn-hero-tag')}>{traits.length} traits</span> : null}
            </div>
          </div>
        </div>

        {/* Custom stepper inside the body (below the hero, above the
            active pane). Same step data as the FormModal's built-in
            rail — we just want the layout to put the hero at the top. */}
        <nav className={sc('psn-rail')} aria-label="persona wizard steps">
          {STEPS.map((s, i) => {
            const isActive = s.id === step
            const isPast = i < currentStepIdx
            return (
              <button
                key={s.id}
                type="button"
                className={sc(`psn-rail-step${isActive ? ' is-active' : ''}${isPast ? ' is-past' : ''}`)}
                onClick={() => { setStep(s.id) }}
                disabled={phase === 'saving'}
                aria-current={isActive ? 'step' : undefined}
                data-stagger
              >
                <span className={sc('psn-rail-step-num')}>0{i + 1}</span>
                <span className={sc('psn-rail-step-icon')}>
                  <Icon name={s.icon} size={13} />
                </span>
                <span className={sc('psn-rail-step-label')}>{s.label}</span>
                <span className={sc('psn-rail-step-hint')}>{s.hint}</span>
              </button>
            )
          })}
        </nav>

        {step === 'identity' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>Identity</h3>
              <p className={sc('psn-pane-hint')}>角色对外显示的称呼和 ID。Live2D 模型留空按 ID 自动查找。</p>
            </div>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField label="名字" required hint="对外显示的称呼。中英文皆可。" valid={name.trim().length > 0}>
                <TextInput value={name} placeholder="例: Mioi" autoFocus onValueChange={(v) => { setName(v) }} />
              </FormField>
              <FormField
                label="ID"
                required
                hint={isEdit ? 'ID 锁定, 不可改。' : idDirty ? '已锁定为自定义 ID。' : '从名字自动派生, 可手动覆盖。'}
                valid={/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)}
                invalid={id.length > 0 && !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)}
                disabled={isEdit}
              >
                <TextInput
                  value={id}
                  placeholder="不指定自动派生"
                  disabled={isEdit}
                  onValueChange={(v) => {
                    setId(asciiKebab(v))
                    setIdDirty(true)
                  }}
                />
              </FormField>
            </div>
            <FormField
              label="Live2D 模型"
              hint="选择已扫描的模型，或直接输入真实路径（如 mioi 或 models/mioi/model3.json）。绑定了可解析路径后，顶部头像会渲染模型头部预览。"
            >
              <Dropdown
                items={live2dItems}
                value={live2d}
                onValueChange={setLive2d}
                variant="field"
                block
                searchable
                searchPlaceholder="搜索或输入路径…"
                allowCustom
              />
            </FormField>
          </div>
        ) : null}

        {step === 'personality' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>Personality</h3>
              <p className={sc('psn-pane-hint')}>性格、特征、音色。下方实时预览渲染结果。</p>
            </div>
            <FormField
              label="性格描述"
              hint="Markdown · 列表 / 标题 / **强调** 都会被渲染。"
              valid={character.trim().length > 0}
            >
              <CodeEditor
                value={character}
                onValueChange={setCharacter}
                language="markdown"
                height="180px"
                placeholder="例：十八岁的开朗女孩子，喜欢画画、玩拼图……"
              />
            </FormField>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField label="特征" hint="回车或逗号分隔, 点击 × 删除。">
                <ChipInput values={traits} onValueChange={setTraits} placeholder="活泼, 好奇, 热情" />
              </FormField>
              <FormField label="说话风格" hint="写进角色卡给模型读的文风描述——不是 TTS 音色，发声的音色在下面选。">
                <div className={sc('psn-voice')}>
                  <span className={sc('psn-voice-mark')} aria-hidden>
                    「
                  </span>
                  <TextInput value={voice} placeholder="例: 甜美童声, 带一点俏皮" onValueChange={setVoice} />
                  <span className={sc('psn-voice-mark')} aria-hidden>
                    」
                  </span>
                </div>
              </FormField>
            </div>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField
                label="TTS 引擎"
                hint="这个角色用哪个引擎说话。留空跟随全局默认——换引擎时音色要一起重选。"
              >
                <Dropdown variant="field" block value={ttsEngine} onValueChange={setTtsEngine} items={engineItems} />
              </FormField>
              <FormField
                label="TTS 音色"
                hint={`来自 ${voiceProviderId || '—'} 的音色库。留空跟随引擎自己的音色。`}
              >
                <Dropdown variant="field" block value={ttsVoice} onValueChange={setTtsVoice} items={voiceItems} />
              </FormField>
            </div>
          </div>
        ) : null}

        {step === 'runtime' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>Live2D Runtime</h3>
              <p className={sc('psn-pane-hint')}>表情清单、情绪标签、闲置动作组、点击身体部位的反应。</p>
            </div>

            <FormField label="可用表情" hint="按分类管理 LLM 可调用的表情。点击未分类表情可分配到分类。">
              <ExpressionPicker
                personaId={editing?.id ?? id}
                categories={expressionCategories}
                onChange={setExpressionCategories}
              />
            </FormField>

            <FormField label="情绪标签" hint="LLM 可能在回复里使用这些括号标签, 如 (laughs)、(sighs)。">
              <ChipInput values={emotionVector} onValueChange={setEmotionVector} placeholder="(laughs), (sighs), (gasps)" />
            </FormField>

            <FormField label="闲置动作组" hint="定时器会从这些 motion group 里随机抽一个播放。">
              <div className={sc('psn-idle-picker')}>
                <IdleMotionGroupsPicker
                  selected={idleMotionGroups}
                  onChange={setIdleMotionGroups}
                  personaId={editing?.id ?? id}
                />
              </div>
            </FormField>

            <FormField label="点击身体部位的反应" hint="从下方选一个身体部位即可绑定反应。">
              <ClickActionsEditor
                value={clickActions}
                onChange={setClickActions}
                disabled={phase === 'saving'}
                personaId={editing?.id ?? id}
              />
            </FormField>
          </div>
        ) : null}
      </div>

      {fullscreen && modelUrl ? createPortal(
        <div className={sc('psn-preview-fullscreen')} role="dialog" aria-modal="true" aria-label="Live2D 模型全屏预览">
          <button
            type="button"
            className={sc('psn-preview-close')}
            onClick={closeFullscreen}
            aria-label="关闭预览"
            title="关闭预览 (Esc)"
          >
            <Icon name="close" size={16} />
          </button>
          <ModelPreview url={modelUrl} role="fullscreen" level={fsLevel} onLevelChange={setFsLevel} />
        </div>,
        document.body,
      ) : null}
    </FormModal>
  )
}

/** FormField — alias to the public Field from form-modal. The import
 *  path stays short via a local re-export so the call sites read
 *  clean. */
import { Field as FormField } from '@lucky/ui-components/form-modal/index.js'
import css from './personas-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const sc = makeScoped(css)

/** Expression category editor — compact chip rows with inline add dropdown.
 *  Always shows persona data even when model resources are unavailable. */
function ExpressionPicker({
  personaId,
  categories,
  onChange,
}: {
  personaId: string
  categories: Record<string, string[]>
  onChange: (next: Record<string, string[]>) => void
}): React.JSX.Element {
  const [modelExprs, setModelExprs] = useState<string[]>([])
  const [addingCat, setAddingCat] = useState(false)
  const [newCatName, setNewCatName] = useState('')

  useEffect(() => {
    let cancelled = false
    if (!personaId) {
      setModelExprs([])
      return
    }
    void live2dModel(personaId).then((m) => {
      if (!cancelled) setModelExprs((m?.resources.expressions ?? []).map(e => e.name))
    })
      .catch(() => {
        /* keep whatever we already have */
      })
    return () => {
      cancelled = true
    }
  }, [personaId])

  const catNames = Object.keys(categories)

  function addTo(cat: string, name: string): void {
    if (!name) return
    const cur = categories[cat] ?? []
    if (cur.includes(name)) return
    onChange({ ...categories, [cat]: [...cur, name] })
  }
  function removeFrom(cat: string, name: string): void {
    const cur = categories[cat] ?? []
    onChange({ ...categories, [cat]: cur.filter(n => n !== name) })
  }
  function addCategory(): void {
    const name = newCatName.trim()
    if (!name || catNames.includes(name)) return
    onChange({ ...categories, [name]: [] })
    setNewCatName('')
    setAddingCat(false)
  }

  // Merged pool: model expressions + any expression already in persona data.
  const allKnown = useMemo(() => {
    const s = new Set(modelExprs)
    for (const names of Object.values(categories)) for (const n of names) s.add(n)
    return [...s].sort()
  }, [modelExprs, categories])

  function addItems(used: string[]): Array<{ value: string; label: string }> {
    const usedSet = new Set(used)
    return allKnown.filter(n => !usedSet.has(n)).map(n => ({ value: n, label: n }))
  }

  return (
    <div className={sc('psn-expr')}>
      {catNames.map((cat) => {
        const used = categories[cat] ?? []
        return (
          <div key={cat} className={sc('psn-expr-cat')}>
            <div className={sc('psn-expr-cat-head')}>
              <span className={sc('psn-expr-cat-name')}>{cat}</span>
              <span className={sc('psn-expr-cat-count')}>{used.length}</span>
              <button
                type="button"
                className={sc('psn-expr-cat-del')}
                onClick={() => {
                  const u = { ...categories }
                  Reflect.deleteProperty(u, cat)
                  onChange(u)
                }}
                title="删除分类"
                aria-label={`删除 ${cat}`}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
            <div className={sc('psn-expr-chips')}>
              {used.map(name => (
                <span key={name} className={sc('psn-expr-chip')}>
                  {name}
                  <button
                    type="button"
                    className={sc('psn-expr-chip-x')}
                    onClick={() => { removeFrom(cat, name) }}
                    aria-label={`移除 ${name}`}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </span>
              ))}
              <span className={sc('psn-expr-add')}>
                <Dropdown
                  value=""
                  items={addItems(used)}
                  onValueChange={(v) => { addTo(cat, v) }}
                  placeholder="+"
                  searchable
                  searchPlaceholder="搜索或新增表达式…"
                  allowCustom
                  size="sm"
                />
              </span>
            </div>
          </div>
        )
      })}

      {addingCat ? (
        <div className={sc('psn-expr-add-cat')}>
          <TextInput
            value={newCatName}
            placeholder="分类名称"
            autoFocus
            onValueChange={setNewCatName}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') addCategory()
              if (e.key === 'Escape') {
                setAddingCat(false)
                setNewCatName('')
              }
            }}
          />
          <button
            type="button"
            className={sc('psn-expr-add-cat-ok')}
            onClick={addCategory}
            disabled={!newCatName.trim()}
          >
            确认
          </button>
          <button
            type="button"
            className={sc('psn-expr-add-cat-cancel')}
            onClick={() => {
              setAddingCat(false)
              setNewCatName('')
            }}
          >
            取消
          </button>
        </div>
      ) : (
        <button type="button" className={sc('psn-expr-add-cat-btn')} onClick={() => { setAddingCat(true) }}>
          <Icon name="plus" size={12} /> 添加分类
        </button>
      )}
    </div>
  )
}

/** Click actions editor — newest first, unified chip-input styling. */
function ClickActionsEditor({
  value,
  onChange,
  disabled = false,
  personaId,
}: {
  value: Record<string, ClickAction>
  onChange: (next: Record<string, ClickAction>) => void
  disabled?: boolean
  personaId: string
}): React.JSX.Element {
  const [modelParts, setModelParts] = useState<Array<{ id: string; name?: string }>>([])
  const [modelExprs, setModelExprs] = useState<string[]>([])
  useEffect(() => {
    let cancelled = false
    if (!personaId) {
      setModelParts([])
      setModelExprs([])
      return
    }
    void live2dModel(personaId)
      .then((m) => {
        if (cancelled) return
        setModelParts(m?.resources.parts ?? [])
        setModelExprs((m?.resources.expressions ?? []).map(e => e.name))
      })
      .catch(() => {
        if (!cancelled) {
          setModelParts([])
          setModelExprs([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [personaId])

  const entries = Object.entries(value).reverse()
  const usedSet = new Set(Object.keys(value))
  const partItems = modelParts
    .filter(part => !usedSet.has(part.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(part => ({ value: part.id, label: part.id, sub: part.name }))

  // Merge model expressions + all expressions ever seen so deselecting
  // an item never removes it from the dropdown list.
  const knownExprsRef = useRef(new Set<string>())
  for (const name of modelExprs) knownExprsRef.current.add(name)
  for (const action of Object.values(value)) {
    for (const name of action.expressions ?? []) knownExprsRef.current.add(name)
  }
  const exprItems = useMemo(
    () => [...knownExprsRef.current].sort().map(name => ({ value: name, label: name })),
    [modelExprs, value],
  )

  function updatePart(partId: string, action: ClickAction | null): void {
    const next = { ...value }
    if (action === null) Reflect.deleteProperty(next, partId)
    else next[partId] = action
    onChange(next)
  }

  function addPart(partId: string): void {
    if (!partId) return
    // Rebuild object with new key first for top position.
    const ordered: Record<string, ClickAction> = {}
    ordered[partId] = { expressions: [], params: [] }
    for (const [k, v] of Object.entries(value)) ordered[k] = v
    onChange(ordered)
  }

  return (
    <div className={sc('psn-click-editor')}>
      <div className={sc('psn-click-toolbar')}>
        <Dropdown
          value=""
          items={partItems}
          onValueChange={addPart}
          placeholder="添加身体部位反应…"
          searchable
          searchPlaceholder="搜索部位…"
          variant="field"
          block
          disabled={disabled || partItems.length === 0}
        />
        <span className={sc('psn-click-toolbar-count')}>
          {modelParts.length > 0 ? `${usedSet.size}/${modelParts.length}` : ''}
        </span>
      </div>

      {entries.length === 0 ? <div className={sc('psn-click-empty')}>从上方选择一个身体部位绑定反应</div> : null}

      {entries.map(([partId, action]) => (
        <div key={partId} className={sc('psn-click-row')}>
          <div className={sc('psn-click-row-head')}>
            <span className={sc('psn-click-row-name')}>{partId}</span>
            <button
              type="button"
              className={sc('psn-click-row-del')}
              onClick={() => { updatePart(partId, null) }}
              title="删除"
              aria-label={`删除 ${partId}`}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>

          <div className={sc('psn-click-field')}>
            <span className={sc('psn-click-field-label')}>表情</span>
            <Dropdown
              items={exprItems}
              multi
              values={action.expressions ?? []}
              onValuesChange={(next) => {
                updatePart(partId, { ...action, expressions: next })
              }}
              placeholder="选择表情…"
              searchable
              searchPlaceholder="搜索表情…"
              variant="field"
              block
              disabled={exprItems.length === 0}
            />
          </div>

          <div className={sc('psn-click-field')}>
            <span className={sc('psn-click-field-label')}>参数闪烁</span>
            <div className={sc('psn-click-blip')}>
              <ChipInput
                values={action.params ?? []}
                onValueChange={(list) => { updatePart(partId, { ...action, params: list }) }}
                placeholder="ParamAngleX, ParamAngleY"
              />
              <div className={sc('psn-click-blip-row')}>
                <div className={sc('psn-click-blip-cell')}>
                  <span className={sc('psn-click-blip-tag')}>value</span>
                  <div className="ui-chip-input">
                    <input
                      type="number"
                      className="ui-chip-input-field"
                      step={0.1}
                      value={typeof action.value === 'number' ? String(action.value) : ''}
                      placeholder="0.5"
                      onChange={(e) => {
                        const n = Number(e.currentTarget.value)
                        updatePart(partId, {
                          ...action,
                          value: e.currentTarget.value === '' || !Number.isFinite(n) ? undefined : n,
                        })
                      }}
                    />
                  </div>
                </div>
                <div className={sc('psn-click-blip-cell')}>
                  <span className={sc('psn-click-blip-tag')}>duration</span>
                  <div className="ui-chip-input">
                    <input
                      type="number"
                      className="ui-chip-input-field"
                      step={50}
                      min={0}
                      value={typeof action.durationMs === 'number' ? String(action.durationMs) : ''}
                      placeholder="300"
                      onChange={(e) => {
                        const n = Number(e.currentTarget.value)
                        updatePart(partId, {
                          ...action,
                          durationMs:
                            e.currentTarget.value === '' || !Number.isFinite(n)
                              ? undefined
                              : Math.max(0, Math.floor(n)),
                        })
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Idle motion picker — single multi-select Dropdown. */
function IdleMotionGroupsPicker({
  selected,
  onChange,
  personaId,
}: {
  selected: string[]
  onChange: (next: string[]) => void
  personaId: string
}): React.JSX.Element {
  const [motionGroups, setMotionGroups] = useState<string[]>([])
  useEffect(() => {
    let cancelled = false
    if (!personaId) {
      setMotionGroups([])
      return
    }
    void live2dModel(personaId)
      .then((m) => {
        if (!cancelled) setMotionGroups([...new Set((m?.resources.motions ?? []).map(motion => motion.group))])
      })
      .catch(() => {
        /* keep existing */
      })
    return () => {
      cancelled = true
    }
  }, [personaId])

  // Always include the default group "" so it's available for selection.
  const allGroups = useMemo(() => {
    const s = new Set(motionGroups)
    s.add('')
    for (const g of selected) s.add(g)
    return [...s]
  }, [motionGroups, selected])

  const items = allGroups.map(group => ({ value: group, label: group || '默认动作组' }))

  return (
    <Dropdown
      items={items}
      multi
      values={selected}
      onValuesChange={onChange}
      placeholder="选择或输入动作组…"
      searchable
      searchPlaceholder="搜索 / 输入自定义…"
      variant="field"
      block
      allowCustom
    />
  )
}

function asciiKebab(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

/** Fraction of the model height that holds the head's centre — the
 *  default close-up focus for both preview roles. */
const HEAD_FOCUS = 0.1
/** Free-view zoom bounds for the fullscreen role. */
const ZOOM_MIN = 0.6
const ZOOM_MAX = 8
// Fullscreen zoom ladder — whole body (default) → body close-up → head
// close-up scrolling up, whole body → feet scrolling down. One wheel
// step jumps straight to the next rung; the ends are hard boundaries.
const FS_STEPS = [
  { zoom: 3.2, focus: 0.82 }, // 0 bottom close-up (legs + feet)
  { zoom: 1, focus: 0.5 }, // 1 whole body (default)
  { zoom: 3.2, focus: 0.5 }, // 2 body close-up
  { zoom: 4.2, focus: 0.1 }, // 3 head close-up
] as const
// Side rail — quick jump buttons in visual order (top = head).
/** Live2D head preview — a mini PIXI stage that loads the model and
 *  frames its head. Two roles share one component: the hero-avatar
 *  tile (tight head close-up, click → fullscreen) and the fullscreen
 *  overlay (wheel zoom with three focus zones — head / body / bottom).
 *  `containerRef` lets the parent snapshot the canvas (avatar save).
 *
 *  Framing math: the model's height is divided into three zones by a
 *  focus fraction f ∈ [0,1]; the point f of the model height is kept
 *  at the canvas centre: m.y = h/2 + ih·scale·(0.5 − f). The head
 *  close-up default is HEAD_FOCUS (the head's centre ≈ 10% down the
 *  model); f=0.5 is the body, f=1 the feet. */
function ModelPreview({
  url,
  role,
  onClick,
  containerRef,
  level,
  onLevelChange,
}: {
  url: string
  role: 'avatar' | 'fullscreen'
  onClick?: () => void
  containerRef?: React.Ref<HTMLDivElement>
  /** Fullscreen zoom rung (FS_STEPS index) — owned by the parent so the
   *  side rail and the preview share it. Avatar role ignores it. */
  level?: number
  onLevelChange?: (l: number) => void
}): React.JSX.Element {
  const localRef = useRef<HTMLDivElement | null>(null)
  const containerRefFinal = containerRef ?? localRef
  const ctrlRef = useRef<StageController | null>(null)
  const modelRef = useRef<import('pixi-live2d-display').Live2DModel | null>(null)
  // Base-fit scale + canvas dims captured at load; used to recompute
  // the model pose for every view change.
  const metricsRef = useRef<{ w: number; h: number; ih: number; base: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const view = role === 'fullscreen' ? FS_STEPS[level ?? 1] : { zoom: 1, focus: HEAD_FOCUS }
  // Free view layered on the rung framing: pan in layer px + a zoom override
  // (null = whatever zoom the current rung carries). Fullscreen role only —
  // the avatar tile stays framed on the head.
  const panRef = useRef({ x: 0, y: 0 })
  const zoomRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null)

  const applyView = (): void => {
    const m = modelRef.current
    const met = metricsRef.current
    if (!m || !met) return
    const zoom = zoomRef.current ?? view.zoom
    const pan = role === 'fullscreen' ? panRef.current : { x: 0, y: 0 }
    const scale = met.base * zoom
    m.scale.set(scale)
    m.anchor.set(0.5, 0.5)
    m.x = met.w / 2 + pan.x
    m.y = met.h / 2 + met.ih * scale * (0.5 - view.focus) + pan.y
  }
  /** Frame-budget apply: pointer movement must never render React. */
  const scheduleView = (): void => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      applyView()
    })
  }
  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    },
    [],
  )
  // A rung change (the side rail / the middle-click reset) is a snap: the free
  // view it was layered on goes back to the rung's own framing.
  useEffect(() => {
    zoomRef.current = null
    panRef.current = { x: 0, y: 0 }
    applyView()
  }, [level])

  useEffect(() => {
    // A callback ref has no `.current` — fall back to the local one.
    const el = typeof containerRefFinal === 'function' ? localRef.current : containerRefFinal.current
    if (!el || !url) return
    let alive = true
    /** Opaque read — the cleanup closure flips the flag outside this scope. */
    const isAlive = (): boolean => alive
    setFailed(false)
    onLevelChange?.(1)
    void (async () => {
      try {
        const ctrl = await createStage(el, { preserveDrawingBuffer: true })
        ctrlRef.current = ctrl
        const m = await ctrl.loadModel(url)
        if (!isAlive()) {
          ctrl.destroy()
          ctrlRef.current = null
          return
        }
        modelRef.current = m
        // The stage re-fits on the next rAF once mesh bounds exist — that
        // would clobber our framing with a whole-body fit. Re-measure the
        // tight content bounds + re-apply for a few frames so OUR view
        // (head close-up) wins. Content bounds beat the model's canvas
        // size: Live2D canvases are often 2048² with the character drawn
        // in the middle, so canvas-size math shows the whole body.
        let frames = 0
        const measure = (): void => {
          if (!isAlive()) return
          let iw = m.width,
            ih = m.height
          try {
            const b = m.getLocalBounds()
            if (b.width > 0 && b.height > 0) {
              iw = b.width
              ih = b.height
            }
          } catch {
            /* keep m.width / m.height */
          }
          const cw = Math.max(el.clientWidth, 1)
          const ch = Math.max(el.clientHeight, 1)
          metricsRef.current = {
            w: cw,
            h: ch,
            ih,
            base: Math.min(cw / (iw || 1), ch / (ih || 1)) * (role === 'fullscreen' ? 1 : 2.8),
          }
          applyView()
          if (++frames < 8) requestAnimationFrame(measure)
        }
        measure()
      } catch (e) {
        log.warn({ url, err: e }, 'model preview failed')
        if (isAlive()) setFailed(true)
      }
    })()
    return () => {
      alive = false
      modelRef.current = null
      metricsRef.current = null
      ctrlRef.current?.destroy()
      ctrlRef.current = null
    }
  }, [url, role])

  // Wheel — fullscreen only, close-ups only: one step per event moves
  // between 底部 / 身体 / 头部 (up → head, down → bottom; ends are hard
  // boundaries). Scrolling never zooms OUT — 全身 is reachable only via
  // the middle button (还原) or the side rail.
  /** Continuous zoom about the cursor: the point under the pointer keeps its
   *  place while the scale changes, so the gesture reads as "the model moved",
   *  not "the picture jumped". The rail's rungs stay as snap targets. */
  function onWheel(e: React.WheelEvent<HTMLDivElement>): void {
    if (role !== 'fullscreen') return
    e.preventDefault()
    const met = metricsRef.current
    const el = typeof containerRefFinal === 'function' ? localRef.current : containerRefFinal.current
    if (!met || !el) return
    const zoom = zoomRef.current ?? view.zoom
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * Math.exp(-e.deltaY * 0.0016)))
    if (next === zoom) return
    const r = el.getBoundingClientRect()
    const px = e.clientX - r.left - met.w / 2
    const py = e.clientY - r.top - met.h / 2
    const s0 = met.base * zoom
    const s1 = met.base * next
    const pan = panRef.current
    // The focus term scales with the model, so the anchor has to account for it
    // as well as for the pan — otherwise the model creeps while zooming.
    const c0 = met.ih * s0 * (0.5 - view.focus)
    const c1 = met.ih * s1 * (0.5 - view.focus)
    const k = next / zoom
    const anchorY = (py - c0 - pan.y) / s0
    panRef.current = {
      x: px - k * (px - pan.x),
      y: pan.y + (c0 - c1) + anchorY * (s0 - s1),
    }
    zoomRef.current = next
    scheduleView()
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    if (role !== 'fullscreen' || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    panRef.current = { x: panRef.current.x + (e.clientX - d.x), y: panRef.current.y + (e.clientY - d.y) }
    d.x = e.clientX
    d.y = e.clientY
    scheduleView()
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>): void {
    const d = dragRef.current
    if (d && d.id === e.pointerId) dragRef.current = null
  }

  /** Double-click / middle-click: back to the whole-body rung, no pan. */
  function resetView(): void {
    if (role !== 'fullscreen') return
    zoomRef.current = null
    panRef.current = { x: 0, y: 0 }
    onLevelChange?.(1)
    applyView()
  }

  return (
    <div
      ref={containerRefFinal}
      className={sc(`psn-model-preview is-${role}`)}
      onClick={onClick}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={resetView}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          resetView()
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onKeyDown={
        onClick
          ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onClick()
            }
          }
          : undefined
      }
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? '查看全屏模型预览' : undefined}
      title={onClick ? '点击查看全屏预览' : undefined}
    >
      {failed ? <span className={sc('psn-model-preview-failed')}>模型不可用</span> : null}
    </div>
  )
}
