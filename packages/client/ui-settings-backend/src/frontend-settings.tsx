// Frontend live2d-config fields as a real settings surface — switches and
// inputs instead of the raw JSON. Saves go through the same host settings
// write the General page uses; the raw JSON stays available on the backend
// source. Values without a control here (hotkey capture, model picker) are
// shown read-only and point back to 通用.
import { TextInput, Toggle } from '@lucky/ui-primitives'
import type { Settings } from '@lucky/contracts/types.js'
import { updateSettings } from '@lucky/client-runtime/stores/index.js'
import { useUIActions } from '@lucky/client-runtime/stores/index.js'
import css from './frontend-settings.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

export function FrontendSettings({ settings, onSaved }: { settings: Settings; onSaved: () => void }): React.JSX.Element {
  const { toast } = useUIActions()
  const vi: NonNullable<Settings['voiceInput']> = settings.voiceInput ?? { enabled: false, modelId: '', hotkey: '', autoSend: false }
  const patch = (next: Partial<Settings>): (void) => {
    void updateSettings(next)
      .then(onSaved)
      .catch((e: unknown) => { toast(`保存失败：${String(e)}`) })
  }
  const patchVoice = (next: Partial<NonNullable<Settings['voiceInput']>>): (void) => {
    patch({ voiceInput: { ...vi, ...next } })
  }

  return (
    <div className={m('config-form')}>
      <FormSection title="外观" hint="桌面窗口自身的行为">
        <FormRow label="窗口置顶" hint="始终显示在其它窗口之上">
          <Toggle checked={settings.alwaysOnTop} onChange={(v) => { patch({ alwaysOnTop: v }) }} label="窗口置顶" />
        </FormRow>
      </FormSection>

      <FormSection title="语音合成" hint="回复转语音的播放参数">
        <FormRow label="启用 TTS">
          <Toggle checked={settings.ttsEnabled} onChange={(v) => { patch({ ttsEnabled: v }) }} label="启用 TTS" />
        </FormRow>
        <FormRow label="自动播放" hint="回复到达后直接朗读">
          <Toggle checked={settings.autoPlayTTS} onChange={(v) => { patch({ autoPlayTTS: v }) }} label="自动播放" />
        </FormRow>
        <FormRow label="语速" hint="0.5 – 2">
          <TextInput
            type="number"
            step="0.1"
            min="0.5"
            max="2"
            defaultValue={String(settings.ttsSpeed)}
            onBlur={(e) => {
              const v = Number(e.currentTarget.value)
              if (Number.isFinite(v)) patch({ ttsSpeed: Math.min(2, Math.max(0.5, v)) })
            }}
          />
        </FormRow>
        <FormRow label="音量" hint="0 – 1">
          <TextInput
            type="number"
            step="0.05"
            min="0"
            max="1"
            defaultValue={String(settings.ttsVolume)}
            onBlur={(e) => {
              const v = Number(e.currentTarget.value)
              if (Number.isFinite(v)) patch({ ttsVolume: Math.min(1, Math.max(0, v)) })
            }}
          />
        </FormRow>
        <FormRow label="最短分句字符" hint="短句并入下一句">
          <TextInput
            type="number"
            step="1"
            min="1"
            defaultValue={String(settings.ttsMinSegmentChars)}
            onBlur={(e) => {
              const v = Number(e.currentTarget.value)
              if (Number.isFinite(v)) patch({ ttsMinSegmentChars: Math.max(1, Math.round(v)) })
            }}
          />
        </FormRow>
      </FormSection>

      <FormSection title="语音输入" hint="离线识别（sherpa-onnx）">
        <FormRow label="启用语音输入">
          <Toggle checked={vi.enabled} onChange={(v) => { patchVoice({ enabled: v }) }} label="启用语音输入" />
        </FormRow>
        <FormRow label="识别后自动发送">
          <Toggle checked={vi.autoSend} onChange={(v) => { patchVoice({ autoSend: v }) }} label="识别后自动发送" />
        </FormRow>
        <FormRow label="快捷键" hint="在通用 → 语音输入中重新录制">
          <code className={m('config-form-code')}>{vi.hotkey}</code>
        </FormRow>
        <FormRow label="识别模型">
          <code className={m('config-form-code')}>{vi.modelId}</code>
        </FormRow>
      </FormSection>

      <FormSection title="输入" hint="聊天输入框的行为">
        <FormRow label="空闲延迟 (ms)" hint="输入框收起前的等待">
          <TextInput
            type="number"
            step="1000"
            min="1000"
            defaultValue={String(settings.chatInputIdleMs)}
            onBlur={(e) => {
              const v = Number(e.currentTarget.value)
              if (Number.isFinite(v)) patch({ chatInputIdleMs: Math.max(1000, Math.round(v)) })
            }}
          />
        </FormRow>
      </FormSection>

      <FormSection title="连接" hint="本机后端地址（只读）">
        <FormRow label="API 地址">
          <code className={m('config-form-code')}>{settings.apiBaseUrl}</code>
        </FormRow>
        <FormRow label="远程地址">
          <code className={m('config-form-code')}>{settings.remoteBaseUrl ?? '—'}</code>
        </FormRow>
      </FormSection>
    </div>
  )
}

export function FormSection({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className={m('config-form-section')}>
      <header className={m('config-form-section-head')}>
        <span className={m('config-form-section-title')}>{title}</span>
        {hint ? <span className={m('config-form-section-hint')}>{hint}</span> : null}
      </header>
      <div className={m('config-form-rows')}>{children}</div>
    </section>
  )
}

export function FormRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className={m('config-form-row')}>
      <div className={m('config-form-label')}>
        <span className={m('config-form-label-text')}>{label}</span>
        {hint ? <span className={m('config-form-label-hint')}>{hint}</span> : null}
      </div>
      <div className={m('config-form-control')}>{children}</div>
    </div>
  )
}
