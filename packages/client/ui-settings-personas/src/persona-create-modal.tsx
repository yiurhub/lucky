// 新增角色 / 编辑角色 — Live2D 角色档案。
// 3 步 stepper:Identity → Personality → Live2D Runtime。
// FormModal 公共组件(标题/步骤/锁/保存动画) + 紧凑卡片式 pane +
// 高级点击反应(从模型实际部位加载 + 可搜索)。

import { useEffect, useMemo, useRef, useState } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createPortal } from 'react-dom'
import { Button, TextInput, ChipInput, Dropdown, Icon } from '@lucky/ui-primitives'
import { MenuSeparator } from '@lucky/ui-primitives/menu.js'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { createStage } from '@lucky/live2d-stage/stage.js'
import type { StageController } from '@lucky/live2d-stage/stage.js'
import { listLive2dModels } from '@lucky/client-runtime/core/api-client.js'
import { live2dModel } from '@lucky/client-runtime/apis/live2d.js'
import { createPersona, setPersonaAvatar, updatePersona } from '@lucky/client-runtime/apis/personas.js'
import { ttsEngines, ttsVoices, type TtsEngine, type TtsVoice } from '@lucky/client-runtime/apis/tts.js'
import type {
  ClickAction,
  Live2DModelExpression,
  Live2DModelMotion,
  Live2DModelResources,
  Persona,
  ModelInfo,
} from '@lucky/contracts/types.js'
import createLog from '@lucky/client-runtime/logging.js'
import { useT, getLocaleSnapshot } from '@lucky/client-runtime/i18n.js'
import {
  avatarClickMode,
  captureModelAvatar,
  fileToPngDataUrl,
  previewPose,
  resolveAvatarSavePlan,
  zoomPreviewView,
  type PreviewMetrics,
} from './avatar.js'
import { NS } from './locales.js'

const log = createLog('persona')

const EMPTY_RESOURCES: Live2DModelResources = { motions: [], expressions: [], parts: [] }

/** Whether a persona avatar string is a renderable URL/data URL (older raw
 *  records only carry the stored file name like "avatar.png"). */
function isRenderableAvatarSrc(value: string | undefined): value is string {
  return typeof value === 'string' && /^(?:data:image\/|https?:\/\/|blob:|\/)/u.test(value)
}

interface Props {
  open: boolean
  onClose: () => void
  onCreated?: (persona: Persona) => void
  onUpdated?: (persona: Persona) => void
  editing?: Persona | null
}

const STEPS = [
  { id: 'identity', labelKey: 'steps.identity', icon: 'persona' as const, hintKey: 'steps.identityHint' },
  { id: 'personality', labelKey: 'steps.personality', icon: 'sparkles' as const, hintKey: 'steps.personalityHint' },
  { id: 'runtime', labelKey: 'steps.runtime', icon: 'nav-models' as const, hintKey: 'steps.runtimeHint' },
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
  const t = useT(NS)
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
  // Resolved model URL + resource vocabulary — non-null only when the bound
  // value (live2d_model, else the persona id) resolves to an installed model.
  const [modelUrl, setModelUrl] = useState<string | null>(null)
  const [modelResources, setModelResources] = useState<Live2DModelResources>(EMPTY_RESOURCES)
  const [modelChecking, setModelChecking] = useState(false)
  // Uploaded or shot avatar data URL; saves overwrite the stored avatar with it.
  const [diyAvatar, setDiyAvatar] = useState<string | null>(null)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  // Bumped per preview open so the stage always remounts fresh.
  const [previewKey, setPreviewKey] = useState(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const previewRootRef = useRef<HTMLDivElement | null>(null)
  const captureFrameRef = useRef<HTMLDivElement | null>(null)
  const previewCtrlRef = useRef<StageController | null>(null)
  const [expressionCategories, setExpressionCategories] = useState<Record<string, string[]>>({})
  const [emotionVector, setEmotionVector] = useState<string[]>([])
  const [clickActions, setClickActions] = useState<Record<string, ClickAction>>({})
  const [idleMotionGroups, setIdleMotionGroups] = useState<string[]>([])
  const [step, setStep] = useState<StepId>('identity')

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      const missing: string[] = []
      if (name.trim().length === 0) missing.push(t('form.missingName'))
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)) missing.push(t('form.missingId'))
      if (missing.length > 0) throw new Error(t('form.invalidRequired', { items: missing.join(t('form.listSeparator')) }))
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
      // Avatar source per the save plan: a DIY upload/shot wins, an existing
      // avatar is never overwritten, and a model-matched persona with no
      // avatar falls back to the head-close-up frame grab (best-effort).
      const plan = resolveAvatarSavePlan({
        diyAvatar,
        existingAvatar: Boolean(editing?.avatar),
        hasModel: modelUrl !== null,
      })
      const persistAvatar = async (personaId: string): Promise<Persona | null> => {
        let avatarDataUrl: string | null = null
        if (plan.kind === 'diy') avatarDataUrl = plan.dataUrl
        else if (plan.kind === 'capture') {
          avatarDataUrl = modelUrl ? await captureModelAvatar(modelUrl) : null
          if (!avatarDataUrl) log.warn({ id: personaId }, 'avatar frame grab failed')
        }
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
    setDiyAvatar(null)
    setAvatarError(null)
    setPreviewOpen(false)
    setPreviewReady(false)
    setPreviewError(null)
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

  // Resolve the bound model value (live2d_model, else the persona id) to a
  // loadable URL plus its action vocabulary whenever it changes.
  useEffect(() => {
    if (!open) {
      setModelUrl(null)
      setModelResources(EMPTY_RESOURCES)
      setModelChecking(false)
      setPreviewOpen(false)
      setPreviewReady(false)
      return
    }
    const picked = live2d.trim()
    const v = picked || id.trim()
    if (!v) {
      setModelUrl(null)
      setModelResources(EMPTY_RESOURCES)
      setModelChecking(false)
      return
    }
    let cancelled = false
    setModelChecking(true)
    const resolveNow = (): void => {
      void live2dModel(v)
        .then((m) => {
          if (cancelled) return
          setModelUrl(m?.url ?? null)
          setModelResources(m?.resources ?? EMPTY_RESOURCES)
          setModelChecking(false)
        })
        .catch(() => {
          if (cancelled) return
          setModelUrl(null)
          setModelResources(EMPTY_RESOURCES)
          setModelChecking(false)
        })
    }
    // A picked model resolves on the spot; an id being typed settles first, so
    // the model check isn't repeated once per keystroke.
    const timer = picked ? null : window.setTimeout(resolveNow, 300)
    if (timer === null) resolveNow()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [open, live2d, id])

  useEffect(() => {
    if (modelUrl === null) {
      setPreviewOpen(false)
      setPreviewReady(false)
    }
  }, [modelUrl])

  function closePreview(): void {
    setPreviewOpen(false)
    setPreviewError(null)
    previewCtrlRef.current = null
  }

  useEffect(() => {
    if (!previewOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closePreview()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [previewOpen])

  const hasModel = modelUrl !== null
  const existingAvatarSrc = isRenderableAvatarSrc(editing?.avatar) ? editing.avatar : null
  const heroAvatar = diyAvatar ?? existingAvatarSrc

  function onAvatarClick(): void {
    if (modelChecking) return
    if (avatarClickMode(hasModel) === 'preview') {
      setPreviewKey(key => key + 1)
      setPreviewReady(false)
      setPreviewError(null)
      setPreviewOpen(true)
      return
    }
    fileInputRef.current?.click()
  }

  async function onAvatarFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setAvatarError(t('avatar.selectImage'))
      return
    }
    try {
      const dataUrl = await fileToPngDataUrl(file)
      if (!dataUrl.startsWith('data:image/png')) throw new Error('not png')
      setDiyAvatar(dataUrl)
      setAvatarError(null)
    } catch {
      setAvatarError(t('avatar.readFailed'))
    }
  }

  function shootAvatar(): void {
    let dataUrl: string | null = null
    try {
      const frame = captureFrameRef.current
      const canvas = previewRootRef.current?.querySelector('canvas')
      if (frame && canvas) {
        // The stage runs without preserveDrawingBuffer; draw synchronously so
        // the read below captures this frame in the same task.
        previewCtrlRef.current?.renderNow()
        const frameRect = frame.getBoundingClientRect()
        const canvasRect = canvas.getBoundingClientRect()
        const scaleX = canvas.width / Math.max(canvasRect.width, 1)
        const scaleY = canvas.height / Math.max(canvasRect.height, 1)
        const size = Math.min(frameRect.width, frameRect.height)
        const sx = (frameRect.left + (frameRect.width - size) / 2 - canvasRect.left) * scaleX
        const sy = (frameRect.top + (frameRect.height - size) / 2 - canvasRect.top) * scaleY
        const out = document.createElement('canvas')
        out.width = 512
        out.height = 512
        const ctx = out.getContext('2d')
        if (ctx && size > 0) {
          ctx.drawImage(canvas, sx, sy, size * scaleX, size * scaleY, 0, 0, out.width, out.height)
          dataUrl = out.toDataURL('image/png')
        }
      }
    } catch {
      dataUrl = null
    }
    if (!dataUrl?.startsWith('data:image/png')) {
      setPreviewError(t('avatar.captureFailed'))
      return
    }
    setDiyAvatar(dataUrl)
    setPreviewError(null)
  }

  function playPreviewMotion(motion: Live2DModelMotion): void {
    const ctrl = previewCtrlRef.current
    if (!ctrl) return
    if (!ctrl.playMotion(motion.group, motion.index)) {
      log.warn({ motion }, 'preview motion did not start')
    }
  }

  function playPreviewExpression(expression: Live2DModelExpression, mode: 'replace' | 'stack' = 'replace'): void {
    previewCtrlRef.current?.setExpression(expression.name, { mode, file: expression.file })
  }

  const localeRevision = getLocaleSnapshot().revision
  const live2dItems = useMemo(
    () => [
      { value: '', label: t('form.live2dDefault') },
      ...live2dModels.map(m => ({ value: m.id, label: m.name })),
    ],
    [live2dModels, t, localeRevision],
  )

  const engineItems = useMemo(
    () => [
      { value: '', label: globalEngine ? t('form.followGlobalEngine', { engine: globalEngine }) : t('form.followGlobalDefault') },
      ...engineList.map(e => ({ value: e.id, label: e.displayName, sub: e.id })),
    ],
    [engineList, globalEngine, t, localeRevision],
  )

  const voiceItems = useMemo(
    () => [
      {
        value: '',
        label: t('form.followEngineVoice'),
        sub: engineList.find(e => e.id === boundEngine)?.voice ?? voiceList.at(0)?.id ?? t('form.engineNoVoice'),
      },
      ...voiceList.map(v => ({ value: v.id, label: v.name, sub: v.description ?? v.id })),
    ],
    [voiceList, engineList, boundEngine, t, localeRevision],
  )

  useEffect(() => {
    if (isEdit || idDirty) return
    setId(asciiKebab(name))
  }, [name, idDirty, isEdit])

  if (!open) return null
  const initial = (name.trim() || id || '?').charAt(0).toUpperCase()
  const live2dLabel = live2d ? (live2dModels.find(m => m.id === live2d)?.name ?? live2d) : t('form.live2dDefaultShort')
  const verb = isEdit ? t('form.save') : t('form.create')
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
      noEnterSubmit
      onOpenChange={onClose}
      phase={phase}
      error={error}
      onConfirm={() => void submit()}
      onPrev={currentStepIdx > 0 ? goPrev : undefined}
      onNext={!isLast ? goNext : undefined}
      isLastStep={isLast}
      idleLabel={verb}
      savingLabel={isEdit ? t('form.savingSave') : t('form.savingCreate')}
      hint={verb}
      title={
        <span className={sc('psn-modal-title')}>
          <span className={sc('psn-modal-title-eyebrow')}>{isEdit ? t('form.eyebrowEdit') : t('form.eyebrowCreate')}</span>
          <span className={sc('psn-modal-title-main')}>{isEdit ? t('form.titleEdit') : t('form.titleCreate')}</span>
        </span>
      }
    >
      <div className={sc('psn-body')}>
        {/* Hero strip — avatar + name + tags, pinned to the top of the
            body. The FormModal stepper is hidden (steps={false}) so the
            hero doesn't get pushed below the rail. */}
        <div className={sc('psn-hero')}>
          <div className={sc('psn-hero-avatar')}>
            <span className={sc('psn-hero-avatar-ring')} aria-hidden />
            <button
              type="button"
              className={sc('psn-hero-avatar-btn')}
              onClick={onAvatarClick}
              disabled={modelChecking}
              aria-label={hasModel ? t('hero.previewAria') : t('hero.uploadAria')}
              title={hasModel ? t('hero.previewTitle') : t('hero.uploadTitle')}
            >
              {heroAvatar ? (
                <img className={sc('psn-hero-avatar-img')} src={heroAvatar} alt="" />
              ) : (
                <span className={sc('psn-hero-avatar-glyph')}>{initial}</span>
              )}
            </button>
            <Button
              variant="ghost"
              iconOnly
              className={sc('psn-hero-avatar-action')}
              onClick={onAvatarClick}
              disabled={modelChecking}
              aria-label={hasModel ? t('hero.actionPreview') : t('hero.actionUpload')}
              title={hasModel ? t('hero.actionPreview') : t('hero.actionUpload')}
            >
              <Icon name={hasModel ? 'eye' : 'edit'} size={13} />
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              hidden
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => { void onAvatarFile(e) }}
            />
          </div>
          <div className={sc('psn-hero-meta')}>
            <div className={sc('psn-hero-eyebrow')}>{t('hero.character')}</div>
            <h2 className={sc('psn-hero-name')}>
              {name.trim() || <span className={sc('psn-hero-name-empty')}>{t('hero.unnamed')}</span>}
            </h2>
            <div className={sc('psn-hero-tags')}>
              <Tag tone="outline">{id || t('hero.noId')}</Tag>
              {live2d ? <Tag tone="info">Live2D · {live2dLabel}</Tag> : null}
              {traits.length > 0 ? <Tag tone="outline">{t('hero.traitsCount', { count: traits.length })}</Tag> : null}
            </div>
            {avatarError ? <p className={sc('psn-hero-avatar-error')} role="alert">{avatarError}</p> : null}
          </div>
        </div>

        {/* Custom stepper inside the body (below the hero, above the
            active pane). Same step data as the FormModal's built-in
            rail — we just want the layout to put the hero at the top. */}
        <nav className={sc('psn-rail')} aria-label={t('wizard.stepsAria')}>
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
                  <Icon name={s.icon} size={14} />
                </span>
                <span className={sc('psn-rail-step-label')}>{t(s.labelKey)}</span>
                <span className={sc('psn-rail-step-hint')}>{t(s.hintKey)}</span>
              </button>
            )
          })}
        </nav>

        {step === 'identity' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>{t('step.identityTitle')}</h3>
              <p className={sc('psn-pane-hint')}>{t('step.identityHint')}</p>
            </div>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField label={t('field.name')} required hint={t('field.nameHint')} valid={name.trim().length > 0}>
                <TextInput value={name} placeholder={t('field.namePlaceholder')} autoFocus onValueChange={(v) => { setName(v) }} />
              </FormField>
              <FormField
                label={t('field.id')}
                required
                hint={isEdit ? t('field.idHintLocked') : idDirty ? t('field.idHintCustom') : t('field.idHintDerived')}
                valid={/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)}
                invalid={id.length > 0 && !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id)}
                disabled={isEdit}
              >
                <TextInput
                  value={id}
                  placeholder={t('field.idPlaceholder')}
                  disabled={isEdit}
                  onValueChange={(v) => {
                    setId(asciiKebab(v))
                    setIdDirty(true)
                  }}
                />
              </FormField>
            </div>
            <FormField
              label={t('field.live2dModel')}
              hint={t('field.live2dHint')}
            >
              <Dropdown
                items={live2dItems}
                value={live2d}
                onValueChange={setLive2d}
                variant="field"
                block
                searchable
                searchPlaceholder={t('field.live2dSearchPlaceholder')}
                allowCustom
              />
            </FormField>
          </div>
        ) : null}

        {step === 'personality' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>{t('step.personalityTitle')}</h3>
              <p className={sc('psn-pane-hint')}>{t('step.personalityHint')}</p>
            </div>
            <FormField
              label={t('field.character')}
              hint={t('field.characterHint')}
              valid={character.trim().length > 0}
            >
              <CodeEditor
                value={character}
                onValueChange={setCharacter}
                language="markdown"
                height="180px"
                placeholder={t('field.characterPlaceholder')}
              />
            </FormField>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField label={t('field.traits')} hint={t('field.traitsHint')}>
                <ChipInput values={traits} onValueChange={setTraits} placeholder={t('field.traitsPlaceholder')} />
              </FormField>
              <FormField label={t('field.voiceStyle')} hint={t('field.voiceStyleHint')}>
                <div className={sc('psn-voice')}>
                  <span className={sc('psn-voice-mark')} aria-hidden>
                    「
                  </span>
                  <TextInput value={voice} placeholder={t('field.voiceStylePlaceholder')} onValueChange={setVoice} />
                  <span className={sc('psn-voice-mark')} aria-hidden>
                    」
                  </span>
                </div>
              </FormField>
            </div>
            <div className={sc('psn-grid is-cols-2')}>
              <FormField
                label={t('field.ttsEngine')}
                hint={t('field.ttsEngineHint')}
              >
                <Dropdown variant="field" block value={ttsEngine} onValueChange={setTtsEngine} items={engineItems} />
              </FormField>
              <FormField
                label={t('field.ttsVoice')}
                hint={t('field.ttsVoiceHint', { provider: voiceProviderId || '—' })}
              >
                <Dropdown variant="field" block value={ttsVoice} onValueChange={setTtsVoice} items={voiceItems} />
              </FormField>
            </div>
          </div>
        ) : null}

        {step === 'runtime' ? (
          <div className={sc('psn-pane')}>
            <div className={sc('psn-pane-head')}>
              <h3 className={sc('psn-pane-title')}>{t('step.runtimeTitle')}</h3>
              <p className={sc('psn-pane-hint')}>{t('step.runtimeHint')}</p>
            </div>

            <FormField label={t('field.expressions')} hint={t('field.expressionsHint')}>
              <ExpressionPicker
                personaId={editing?.id ?? id}
                categories={expressionCategories}
                onChange={setExpressionCategories}
              />
            </FormField>

            <FormField label={t('field.emotionTags')} hint={t('field.emotionTagsHint')}>
              <ChipInput values={emotionVector} onValueChange={setEmotionVector} placeholder={t('field.emotionTagsPlaceholder')} />
            </FormField>

            <FormField label={t('field.idleMotions')} hint={t('field.idleMotionsHint')}>
              <IdleMotionGroupsPicker
                selected={idleMotionGroups}
                onChange={setIdleMotionGroups}
                personaId={editing?.id ?? id}
              />
            </FormField>

            <FormField label={t('field.clickActions')} hint={t('field.clickActionsHint')}>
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

      {previewOpen && modelUrl ? createPortal(
        <div
          ref={previewRootRef}
          className={sc('psn-preview-fullscreen')}
          role="dialog"
          aria-modal="true"
          aria-label={t('preview.dialogAria')}
        >
          <ModelPreview
            key={previewKey}
            url={modelUrl}
            controllerRef={previewCtrlRef}
            expressions={modelResources.expressions}
            onReady={() => { setPreviewReady(true) }}
            onStageClick={() => {
              if (modelResources.motions.length > 0) playPreviewMotion(modelResources.motions[0])
            }}
          />

          <div className={sc('psn-preview-topbar')}>
            <div className={sc('psn-preview-heading')}>
              <span className={sc('psn-preview-eyebrow')}>{t('preview.eyebrow')}</span>
              <h3 className={sc('psn-preview-title')}>{t('preview.title')}</h3>
            </div>
            <p className={sc('psn-preview-tip')}>{t('preview.tip')}</p>
          </div>

          <Button
            variant="ghost"
            iconOnly
            className={sc('psn-preview-close')}
            onClick={closePreview}
            aria-label={t('preview.closeAria')}
            title={t('preview.closeTitle')}
            autoFocus
          >
            <Icon name="close" size={16} />
          </Button>

          <div className={sc('psn-preview-stage')}>
            <div ref={captureFrameRef} className={sc('psn-capture-frame')}>
              <span className={sc('psn-capture-tag')}><Tag tone="solid">{t('preview.frameTag')}</Tag></span>
            </div>
          </div>

          <aside className={sc('psn-capture-dock')}>
            <div className={sc('psn-capture-side')}>
              <div className={sc('psn-capture-result-row')}>
                <div className={sc('psn-capture-result')}>
                  {heroAvatar ? (
                    <img src={heroAvatar} alt={t('preview.avatarAlt')} />
                  ) : (
                    <span className={sc('psn-capture-result-glyph')}>{initial}</span>
                  )}
                </div>
                <div className={sc('psn-capture-result-meta')}>
                  <span className={sc('psn-capture-result-label')}>
                    {diyAvatar ? t('preview.avatarDiy') : existingAvatarSrc ? t('preview.avatarCurrent') : t('preview.avatarNone')}
                  </span>
                  <span className={sc('psn-capture-result-hint')}>
                    {diyAvatar
                      ? t('preview.hintDiy')
                      : editing?.avatar
                        ? t('preview.hintExisting')
                        : t('preview.hintAutoCapture')}
                  </span>
                </div>
              </div>
              <div className={sc('psn-capture-actions')}>
                <Button variant="primary" size="field" onClick={shootAvatar} disabled={!previewReady}>
                  <Icon name="save" size={12} /> {diyAvatar ? t('preview.reshoot') : t('preview.shoot')}
                </Button>
                {diyAvatar ? (
                  <Button
                    variant="outline"
                    size="field"
                    onClick={() => { setDiyAvatar(null); setPreviewError(null) }}
                  >
                    <Icon name="trash" size={12} /> {t('preview.clear')}
                  </Button>
                ) : null}
              </div>
              {previewError ? <p className={sc('psn-capture-error')} role="alert">{previewError}</p> : null}
            </div>

            <div className={sc('psn-preview-vocab')}>
              <div className={sc('psn-preview-vocab-head')}>
                <span>{t('preview.vocabTitle')}</span>
                <span className={sc('psn-preview-vocab-count')}>
                  {modelResources.motions.length + modelResources.expressions.length}
                </span>
              </div>
              {modelResources.motions.length + modelResources.expressions.length === 0 ? (
                <div className={sc('psn-preview-empty')}>{t('preview.vocabEmpty')}</div>
              ) : (
                <div className={sc('psn-preview-menu')} role="menu" aria-label={t('preview.vocabTitle')}>
                  {modelResources.motions.length > 0 ? (
                    <div className={sc('psn-preview-section')} role="group" aria-label={t('preview.motions')}>
                      <div className={sc('psn-preview-section-head')}>
                        <span>{t('preview.motions')}</span>
                        <span>{modelResources.motions.length}</span>
                      </div>
                      {modelResources.motions.map(motion => (
                        <button
                          key={`${motion.group}:${motion.index}`}
                          type="button"
                          role="menuitem"
                          className={sc('psn-preview-row')}
                          onClick={() => { playPreviewMotion(motion) }}
                          title={t('preview.motionTitle', { label: motion.label })}
                        >
                          {motion.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {modelResources.motions.length > 0 && modelResources.expressions.length > 0 ? (
                    <MenuSeparator className={sc('psn-preview-sep')} />
                  ) : null}
                  {modelResources.expressions.length > 0 ? (
                    <div className={sc('psn-preview-section')} role="group" aria-label={t('preview.expressions')}>
                      <div className={sc('psn-preview-section-head')}>
                        <span>{t('preview.expressions')}</span>
                        <span>{modelResources.expressions.length}</span>
                      </div>
                      {modelResources.expressions.map(expression => (
                        <div key={expression.name} className={sc('psn-preview-split-row')}>
                          <button
                            type="button"
                            role="menuitem"
                            className={sc('psn-preview-row')}
                            onClick={() => { playPreviewExpression(expression, 'replace') }}
                            title={t('preview.expressionTitle', { name: expression.name })}
                          >
                            {expression.name}
                          </button>
                          <button
                            type="button"
                            className={sc('psn-preview-trailing')}
                            onClick={() => { playPreviewExpression(expression, 'stack') }}
                            title={t('preview.stackTitle', { name: expression.name })}
                            aria-label={t('preview.stackAria', { name: expression.name })}
                          >
                            <Icon name="plus" size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </aside>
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
  const t = useT(NS)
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
              <Button
                variant="ghost"
                iconOnly
                className="list-del"
                onClick={() => {
                  const u = { ...categories }
                  Reflect.deleteProperty(u, cat)
                  onChange(u)
                }}
                title={t('expr.deleteCategoryTitle')}
                aria-label={t('expr.deleteCategoryAria', { category: cat })}
              >
                <Icon name="trash" size={14} />
              </Button>
            </div>
            <div className={sc('psn-expr-chips')}>
              {used.map(name => (
                <span key={name} className={sc('psn-expr-chip')}>
                  {name}
                  <button
                    type="button"
                    className={sc('psn-expr-chip-x')}
                    onClick={() => { removeFrom(cat, name) }}
                    aria-label={t('expr.removeAria', { name })}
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
                  searchPlaceholder={t('expr.searchOrAdd')}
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
            placeholder={t('expr.categoryNamePlaceholder')}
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
          <Button
            variant="primary"
            size="field"
            onClick={addCategory}
            disabled={!newCatName.trim()}
          >
            {t('expr.confirm')}
          </Button>
          <Button
            variant="outline"
            size="field"
            onClick={() => {
              setAddingCat(false)
              setNewCatName('')
            }}
          >
            {t('expr.cancel')}
          </Button>
        </div>
      ) : (
        <Button
          variant="outline"
          size="field"
          className={sc('psn-expr-add-cat-btn')}
          onClick={() => { setAddingCat(true) }}
        >
          <Icon name="plus" size={12} /> {t('expr.addCategory')}
        </Button>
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
  const t = useT(NS)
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
          placeholder={t('click.addPartPlaceholder')}
          searchable
          searchPlaceholder={t('click.searchPart')}
          variant="field"
          block
          disabled={disabled || partItems.length === 0}
        />
        <span className={sc('psn-click-toolbar-count')}>
          {modelParts.length > 0 ? `${usedSet.size}/${modelParts.length}` : ''}
        </span>
      </div>

      {entries.length === 0 ? <div className={sc('psn-click-empty')}>{t('click.empty')}</div> : null}

      {entries.map(([partId, action]) => (
        <div key={partId} className={sc('psn-click-row')}>
          <div className={sc('psn-click-row-head')}>
            <span className={sc('psn-click-row-name')}>{partId}</span>
            <Button
              variant="ghost"
              iconOnly
              className="list-del"
              onClick={() => { updatePart(partId, null) }}
              title={t('click.deleteTitle')}
              aria-label={t('click.deleteAria', { part: partId })}
            >
              <Icon name="trash" size={14} />
            </Button>
          </div>

          <div className={sc('psn-click-field')}>
            <span className={sc('psn-click-field-label')}>{t('click.expressions')}</span>
            <Dropdown
              items={exprItems}
              multi
              values={action.expressions ?? []}
              onValuesChange={(next) => {
                updatePart(partId, { ...action, expressions: next })
              }}
              placeholder={t('click.selectExpressions')}
              searchable
              searchPlaceholder={t('click.searchExpressions')}
              variant="field"
              block
              disabled={exprItems.length === 0}
            />
          </div>

          <div className={sc('psn-click-field')}>
            <span className={sc('psn-click-field-label')}>{t('click.paramBlips')}</span>
            <div className={sc('psn-click-blip')}>
              <ChipInput
                values={action.params ?? []}
                onValueChange={(list) => { updatePart(partId, { ...action, params: list }) }}
                placeholder="ParamAngleX, ParamAngleY"
              />
              <div className={sc('psn-click-blip-row')}>
                <div className={sc('psn-click-blip-cell')}>
                  <span className={sc('psn-click-blip-tag')}>{t('click.value')}</span>
                  <TextInput
                    type="number"
                    step={0.1}
                    aria-label={t('click.value')}
                    value={typeof action.value === 'number' ? String(action.value) : ''}
                    placeholder="0.5"
                    onValueChange={(v) => {
                      const n = Number(v)
                      updatePart(partId, {
                        ...action,
                        value: v === '' || !Number.isFinite(n) ? undefined : n,
                      })
                    }}
                  />
                </div>
                <div className={sc('psn-click-blip-cell')}>
                  <span className={sc('psn-click-blip-tag')}>{t('click.duration')}</span>
                  <TextInput
                    type="number"
                    step={50}
                    min={0}
                    aria-label={t('click.duration')}
                    value={typeof action.durationMs === 'number' ? String(action.durationMs) : ''}
                    placeholder="300"
                    onValueChange={(v) => {
                      const n = Number(v)
                      updatePart(partId, {
                        ...action,
                        durationMs:
                          v === '' || !Number.isFinite(n)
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
  const t = useT(NS)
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

  const items = allGroups.map(group => ({ value: group, label: group || t('idle.defaultGroup') }))

  return (
    <Dropdown
      items={items}
      multi
      values={selected}
      onValuesChange={onChange}
      placeholder={t('idle.placeholder')}
      searchable
      searchPlaceholder={t('idle.searchPlaceholder')}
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

/** Free-view zoom bounds around the avatar head framing. */
const ZOOM_MIN = 0.2
const ZOOM_MAX = 8
const KEY_PAN_STEP = 16

/** The stage config the preview pushes: exact expression name/file pairs from
 *  the model's resources, so every expression loads its real file. */
function previewStageConfig(expressions: Live2DModelExpression[]): {
  lipSyncParam: string
  idleMotionGroups: string[]
  expressionNames: string[]
  expressions: Array<{ name: string; file: string }>
} {
  return {
    lipSyncParam: '',
    idleMotionGroups: [],
    expressionNames: expressions.map(e => e.name),
    expressions: expressions.map(e => ({ name: e.name, file: e.file })),
  }
}

/** Live2D avatar capture preview — a fullscreen PIXI stage with the model
 *  fitted to the whole preview viewport and centred (whole body, focus 0.5),
 *  exactly like the original fullscreen preview. Dragging pans, the wheel
 *  zooms about the cursor, double-click (or 0 / Home) resets the view; the
 *  capture frame is overlaid as a crop guide and never shifts the model. */
function ModelPreview({
  url,
  controllerRef,
  expressions,
  onReady,
  onStageClick,
}: {
  url: string
  controllerRef?: React.MutableRefObject<StageController | null>
  expressions: Live2DModelExpression[]
  onReady?: () => void
  /** A press without a drag on the stage: play the model's first motion. */
  onStageClick?: () => void
}): React.JSX.Element {
  const t = useT(NS)
  const localRef = useRef<HTMLDivElement | null>(null)
  const ctrlRef = useRef<StageController | null>(null)
  const modelRef = useRef<import('pixi-live2d-display').Live2DModel | null>(null)
  // Base-fit scale + canvas dims captured at load; used to recompute
  // the model pose for every view change. `iw` keeps resize re-fits exact.
  const metricsRef = useRef<(PreviewMetrics & { iw: number; ih: number }) | null>(null)
  const [failed, setFailed] = useState(false)
  // Pan in layer px + a zoom override (null = default whole-body framing).
  const panRef = useRef({ x: 0, y: 0 })
  const zoomRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null)
  const pressStartRef = useRef<{ x: number; y: number } | null>(null)
  const movedRef = useRef(false)
  const expressionsRef = useRef(expressions)
  expressionsRef.current = expressions
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onStageClickRef = useRef(onStageClick)
  onStageClickRef.current = onStageClick

  const applyView = (): void => {
    const m = modelRef.current
    const met = metricsRef.current
    if (!m || !met) return
    const pose = previewPose(met, zoomRef.current ?? 1, panRef.current)
    m.scale.set(pose.scale)
    m.anchor.set(0.5, 0.5)
    m.x = pose.x
    m.y = pose.y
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
  // Keep the whole-body fit centred when the preview viewport resizes.
  useEffect(() => {
    const el = localRef.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      const met = metricsRef.current
      if (!met) return
      met.w = Math.max(el.clientWidth, 1)
      met.h = Math.max(el.clientHeight, 1)
      met.base = Math.min(met.w / (met.iw || 1), met.h / (met.ih || 1))
      applyView()
    })
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [])

  useEffect(() => {
    const el = localRef.current
    if (!el || !url) return
    let alive = true
    /** Opaque read — the cleanup closure flips the flag outside this scope. */
    const isAlive = (): boolean => alive
    setFailed(false)
    void (async () => {
      try {
        // No preserveDrawingBuffer: the frame grab calls renderNow() before
        // reading the canvas, so the stage skips the per-frame buffer copy.
        const ctrl = await createStage(el, { maxFps: 30 })
        ctrlRef.current = ctrl
        if (controllerRef) controllerRef.current = ctrl
        ctrl.setLive2DConfig(previewStageConfig(expressionsRef.current))
        const m = await ctrl.loadModel(url)
        if (!isAlive()) {
          ctrl.destroy()
          ctrlRef.current = null
          if (controllerRef) controllerRef.current = null
          return
        }
        modelRef.current = m
        // The stage re-fits on the next rAF once mesh bounds exist — re-measure
        // the tight content bounds and re-apply the same fullscreen adaptive
        // whole-body fit for a few frames so it wins over the stage default.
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
          const met: PreviewMetrics & { iw: number; ih: number } = {
            w: cw,
            h: ch,
            iw,
            ih,
            base: Math.min(cw / (iw || 1), ch / (ih || 1)),
          }
          metricsRef.current = met
          applyView()
          if (frames === 0) onReadyRef.current?.()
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
      if (controllerRef) controllerRef.current = null
    }
  }, [url])

  useEffect(() => {
    const ctrl = ctrlRef.current
    if (ctrl) ctrl.setLive2DConfig(previewStageConfig(expressions))
  }, [expressions])

  /** Continuous zoom about the cursor: the point under the pointer keeps its
   *  place while the scale changes, so the gesture reads as "the model moved",
   *  not "the picture jumped". */
  function handleWheel(e: { deltaY: number; clientX: number; clientY: number; preventDefault: () => void }): void {
    e.preventDefault()
    const met = metricsRef.current
    const el = localRef.current
    if (!met || !el) return
    const zoom = zoomRef.current ?? 1
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * Math.exp(-e.deltaY * 0.0016)))
    if (next === zoom) return
    const r = el.getBoundingClientRect()
    const px = e.clientX - r.left - met.w / 2
    const py = e.clientY - r.top - met.h / 2
    panRef.current = zoomPreviewView(zoom, panRef.current, next, px, py)
    zoomRef.current = next
    scheduleView()
  }

  useEffect(() => {
    const el = localRef.current
    if (!el) return
    const listener = (e: WheelEvent): void => { handleWheel(e) }
    el.addEventListener('wheel', listener, { passive: false })
    return () => { el.removeEventListener('wheel', listener) }
  }, [])

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    pressStartRef.current = { x: e.clientX, y: e.clientY }
    movedRef.current = false
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    const start = pressStartRef.current
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) movedRef.current = true
    panRef.current = { x: panRef.current.x + (e.clientX - d.x), y: panRef.current.y + (e.clientY - d.y) }
    d.x = e.clientX
    d.y = e.clientY
    scheduleView()
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>): void {
    const d = dragRef.current
    if (d && d.id === e.pointerId) {
      dragRef.current = null
      if (!movedRef.current) onStageClickRef.current?.()
    }
    pressStartRef.current = null
  }

  /** Double-click / middle-click: back to the default whole-body framing. */
  function resetView(): void {
    zoomRef.current = null
    panRef.current = { x: 0, y: 0 }
    applyView()
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    let handled = true
    if (e.key === 'ArrowLeft') panRef.current.x -= KEY_PAN_STEP
    else if (e.key === 'ArrowRight') panRef.current.x += KEY_PAN_STEP
    else if (e.key === 'ArrowUp') panRef.current.y -= KEY_PAN_STEP
    else if (e.key === 'ArrowDown') panRef.current.y += KEY_PAN_STEP
    else if (e.key === '+' || e.key === '=') zoomRef.current = Math.min(ZOOM_MAX, (zoomRef.current ?? 1) * 1.15)
    else if (e.key === '-' || e.key === '_') zoomRef.current = Math.max(ZOOM_MIN, (zoomRef.current ?? 1) / 1.15)
    else if (e.key === '0' || e.key === 'Home') resetView()
    else handled = false
    if (handled) {
      e.preventDefault()
      scheduleView()
    }
  }

  return (
    <div
      ref={localRef}
      className={sc('psn-model-preview')}
      role="group"
      tabIndex={0}
      aria-label={t('preview.frameAria')}
      title={t('preview.tip')}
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
      onKeyDown={onKeyDown}
    >
      {failed ? <span className={sc('psn-model-preview-failed')}>{t('preview.modelUnavailable')}</span> : null}
    </div>
  )
}
