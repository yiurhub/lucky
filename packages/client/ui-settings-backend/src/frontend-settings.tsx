// Frontend live2d-config fields as a real settings surface — switches and
// inputs instead of the raw JSON. Saves go through the same host settings
// write the General page uses; the raw JSON stays available on the backend
// source. Values without a control here (hotkey capture, model picker) are
// shown read-only and point back to 通用.
import { useT } from '@lucky/client-runtime/i18n.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { TextInput, Toggle } from '@lucky/ui-primitives'
import type { Settings } from '@lucky/contracts/types.js'
import { updateSettings } from '@lucky/client-runtime/stores/index.js'
import { useUIActions } from '@lucky/client-runtime/stores/index.js'
import css from './frontend-settings.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export function FrontendSettings({ settings, onSaved }: { settings: Settings; onSaved: () => void }): React.JSX.Element {
  const t = useT(NS)
  const { toast } = useUIActions()
  const vi: NonNullable<Settings['voiceInput']> = settings.voiceInput ?? { enabled: false, modelId: '', hotkey: '', autoSend: false }
  const patch = (next: Partial<Settings>): void => {
    void updateSettings(next)
      .then(onSaved)
      .catch((e: unknown) => { toast(t('toast.saveFailed', { error: localizedError(e) })) })
  }
  const patchVoice = (next: Partial<NonNullable<Settings['voiceInput']>>): void => {
    patch({ voiceInput: { ...vi, ...next } })
  }

  return (
    <div className={m('config-form')}>
      <FormSection title={t('frontend.appearanceTitle')} hint={t('frontend.appearanceHint')}>
        <FormRow label={t('frontend.alwaysOnTop')} hint={t('frontend.alwaysOnTopHint')}>
          <Toggle checked={settings.alwaysOnTop} onCheckedChange={(v) => { patch({ alwaysOnTop: v }) }} label={t('frontend.alwaysOnTop')} />
        </FormRow>
      </FormSection>

      <FormSection title={t('frontend.ttsTitle')} hint={t('frontend.ttsHint')}>
        <FormRow label={t('frontend.ttsEnabled')}>
          <Toggle checked={settings.ttsEnabled} onCheckedChange={(v) => { patch({ ttsEnabled: v }) }} label={t('frontend.ttsEnabled')} />
        </FormRow>
        <FormRow label={t('frontend.autoPlay')} hint={t('frontend.autoPlayHint')}>
          <Toggle checked={settings.autoPlayTTS} onCheckedChange={(v) => { patch({ autoPlayTTS: v }) }} label={t('frontend.autoPlay')} />
        </FormRow>
        <FormRow label={t('frontend.speed')} hint={t('frontend.speedHint')}>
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
        <FormRow label={t('frontend.volume')} hint={t('frontend.volumeHint')}>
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
      </FormSection>

      <FormSection title={t('frontend.voiceTitle')} hint={t('frontend.voiceHint')}>
        <FormRow label={t('frontend.voiceEnabled')}>
          <Toggle checked={vi.enabled} onCheckedChange={(v) => { patchVoice({ enabled: v }) }} label={t('frontend.voiceEnabled')} />
        </FormRow>
        <FormRow label={t('frontend.voiceAutoSend')}>
          <Toggle checked={vi.autoSend} onCheckedChange={(v) => { patchVoice({ autoSend: v }) }} label={t('frontend.voiceAutoSend')} />
        </FormRow>
        <FormRow label={t('frontend.hotkey')} hint={t('frontend.hotkeyHint')}>
          <code className={m('config-form-code')}>{vi.hotkey}</code>
        </FormRow>
        <FormRow label={t('frontend.voiceModel')}>
          <code className={m('config-form-code')}>{vi.modelId}</code>
        </FormRow>
      </FormSection>

      <FormSection title={t('frontend.inputTitle')} hint={t('frontend.inputHint')}>
        <FormRow label={t('frontend.idleDelay')} hint={t('frontend.idleDelayHint')}>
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

      <FormSection title={t('frontend.connectionTitle')} hint={t('frontend.connectionHint')}>
        <FormRow label={t('frontend.baseUrl')}>
          <code className={m('config-form-code')}>{settings.baseUrl ?? '—'}</code>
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
