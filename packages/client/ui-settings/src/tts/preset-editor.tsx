import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// TTS preset editor modal. CodeMirror-based body editor (JSON syntax
// highlighting) with a live validity badge. On save the preset is
// patched into the global `settings.ttsPresets` array.

import { useEffect, useMemo, useState } from 'react'
import { Modal, Field, Section, TextInput, Dropdown } from '@lucky/ui-primitives'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { Icon } from '@lucky/ui-primitives'
import { type TtsPreset, getVoiceId } from '@lucky/contracts/types.js'
import { voicesFor, type CustomVoices } from '@lucky/contracts/voices.js'
import type { TtsEngineInfo } from './shared'

interface Props {
  preset: TtsPreset | null
  activeEngine: string
  customVoices: CustomVoices
  /** All configured TTS engines — used to enumerate every provider's
   *  voice list so the dropdown can show voices from any provider,
   *  not just the active engine's. */
  allEngines: TtsEngineInfo[]
  onClose: () => void
  onSave: (p: TtsPreset) => Promise<void>
}

export function PresetEditor({
  preset,
  activeEngine: _activeEngine,
  customVoices,
  allEngines,
  onClose,
  onSave,
}: Props): React.JSX.Element | null {
  const [draft, setDraft] = useState<TtsPreset | null>(preset)
  const [bodyText, setBodyText] = useState<string>(() => (preset ? JSON.stringify(preset.body, null, 2) : ''))
  const [bodyError, setBodyError] = useState<string | null>(null)
  const [voiceId, setVoiceIdState] = useState<string>(() => (preset ? (preset.voice ?? getVoiceId(preset.body)) : ''))

  // useSaveAction MUST run unconditionally, before the early return
  // below — returning null before a hook flips the hook count when
  // `preset` toggles null↔non-null (the "Rendered more hooks than
  // during the previous render" crash).
  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      if (!draft) throw new Error('preset is empty')
      if (bodyError) throw new Error(bodyError)
      await onSave(draft)
    },
    onComplete: onClose,
  })

  // Re-seed the entire draft whenever the editing target changes
  // (user clicks 编辑 on a different preset while the modal is
  // already mounted). `reset(true)` clears the save phase too —
  // without the force flag, the button keeps showing '已保存' from
  // the previous open because the phase state survives the
  // null→preset transition.
  useEffect(() => {
    if (!preset) return
    setDraft(preset)
    setBodyText(JSON.stringify(preset.body, null, 2))
    setVoiceIdState(preset.voice ?? getVoiceId(preset.body))
    setBodyError(null)
    reset(true)
  }, [preset, reset])

  // Collect voices from every TTS provider, not just the active
  // engine's — the dropdown exposes the full picker catalog. Dedupe
  // by `${providerId}/${voiceId}` since voice ids collide across
  // providers. Computed before the early return so the hook count
  // stays stable.
  const allVoices = useMemo(() => {
    const seen = new Set<string>()
    const out: { providerId: string; voice: { id: string; name: string } }[] = []
    for (const e of allEngines) {
      for (const v of voicesFor(e.id, customVoices)) {
        const key = `${e.providerId}/${v.id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ providerId: e.providerId, voice: v })
      }
    }
    return out
  }, [allEngines, customVoices])

  if (!preset || !draft) return null
  const cur = preset
  const curDraft = draft

  function handleBodyChange(text: string): void {
    setBodyText(text)
    try {
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setBodyError('body 必须是 JSON 对象')
        return
      }
      setBodyError(null)
      // Mirror the body into preset.voice so the dropdown tracks
      // JSON edits in both directions. ':voice' is a template
      // placeholder, not a real voice — keep the existing pick.
      const declared = getVoiceId(parsed as Record<string, unknown>)
      const isPlaceholder = !declared || declared === ':voice'
      const next: TtsPreset = isPlaceholder
        ? { ...curDraft, body: parsed as Record<string, unknown> }
        : { ...curDraft, body: parsed as Record<string, unknown>, voice: declared }
      setDraft(next)
      setVoiceIdState(isPlaceholder ? (curDraft.voice ?? '') : declared)
    } catch (e) {
      setBodyError(e instanceof Error ? errorMessage(e) : 'JSON 解析失败')
    }
  }

  function handleVoiceIdChange(v: string): void {
    setVoiceIdState(v)
    // Write the pick into body.voice_setting.voice_id so the preset
    // reads back identical on next open; leaving ':voice' here would
    // drop the pick the moment the JSON editor still defaults.
    const vs = curDraft.body.voice_setting
    const baseVs = vs && typeof vs === 'object' && !Array.isArray(vs) ? { ...(vs as Record<string, unknown>) } : {}
    baseVs.voice_id = v
    const nextBody = { ...curDraft.body, voice_setting: baseVs }
    setDraft({ ...curDraft, voice: v, body: nextBody })
    setBodyText(JSON.stringify(nextBody, null, 2))
    setBodyError(null)
  }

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

  return (
    <div data-phase={phase}>
      <Modal
        open
        size="lg"
        title={`编辑预设 · ${cur.name}`}
        confirmLabel={confirmLabel}
        confirmVariant="primary"
        noEnterSubmit
        onConfirm={() => {
          void submit()
        }}
        onClose={onClose}
      >
        {/* [data-stagger] on the closest existing wrapper; form semantics live on <Modal> */}
        <div data-stagger>
          {[
            <Section index={1} title="身份">
              <Field label="名称" htmlFor="tts-edit-name">
                <TextInput id="tts-edit-name" value={draft.name} onChange={(v) => { setDraft({ ...draft, name: v }) }} />
              </Field>
            </Section>,

            <Section index={2} title="音色">
              <Field
                label="voice_id"
                hint="从音色库下拉选；写进 body.voice_setting.voice_id。engine 取自后端配置（defaults.tts.primary），不在这里选。"
                htmlFor="tts-edit-voice"
              >
                <Dropdown
                  block
                  value={voiceId}
                  onChange={handleVoiceIdChange}
                  placeholder="female-shaonv"
                  items={[
                    ...(voiceId && !allVoices.some(v => v.voice.id === voiceId)
                      ? [{ value: voiceId, label: voiceId, sub: '（不在音色库）' }]
                      : []),
                    ...allVoices.map(({ providerId, voice }) => ({
                      value: voice.id,
                      label: voice.name,
                      sub: `${providerId} · ${voice.id}`,
                    })),
                  ]}
                />
              </Field>
            </Section>,

            <Section index={3} title="Body 模板">
              <div className="editor-frame">
                <div className="editor-frame-head">
                  <span className="editor-frame-title">JSON</span>
                  <span className="editor-frame-meta">
                    {phase === 'error' && error ? (
                      <span className="editor-frame-error">✕ {error}</span>
                    ) : bodyError ? (
                      <span className="editor-frame-error">✕ {bodyError}</span>
                    ) : (
                      <span className="editor-frame-ok">✓ JSON 合法</span>
                    )}
                    <span className="editor-frame-stats">
                      {bodyText.split('\n').length} 行 · {bodyText.length} 字符
                    </span>
                  </span>
                </div>
                <CodeEditor
                  id="tts-edit-body"
                  language="json"
                  value={bodyText}
                  onChange={handleBodyChange}
                  height="420px"
                />
                <p className="editor-frame-hint">
                  backend 在请求时会替换 <code>:text</code> / <code>:voice</code> / <code>:speed</code> /{' '}
                  <code>:volume</code> / <code>:pitch</code>，其他字段作为静态默认值发给 provider。
                </p>
              </div>
            </Section>,
          ].map((node, i) => (
            <div key={i} style={{ '--i': i } as React.CSSProperties}>
              {node}
            </div>
          ))}
        </div>
      </Modal>
    </div>
  )
}
