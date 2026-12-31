// Usage-query configuration panel — the provider source's extracted templates,
// detector tables and strings drive this form (cc-switch's usage-script modal).
// Native templates carry no script (the host answers them), so the extractor
// editor and the script help are hidden for those.

import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { UsageScript } from '@lucky/settings'
import type { ProviderUsageConfig } from '@lucky/providers/usage-types.js'
import { validateTemplate } from '@lucky/util-core/template.js'
import { Field, TextInput, Toggle } from '@lucky/ui-primitives'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { usageKeys, detectUsageProvider, templateTypeFor, useUsageConfig } from './usage-query'
import { saveProviderUsage } from '@lucky/client-runtime/apis/providers.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import { templateDiagnosticText } from './template-support.js'

const sc = makeScoped(css)

/** One row of `providers.listProviders` — what this panel needs of it. */
export interface UsagePanelProvider {
  id: string
  displayName: string
  baseUrl: string
  apiKey: string
  providerType?: string
  category?: string
}

/** Numeric field reader: blank/non-numeric/negative stays undefined (the
 *  schema allows omitting it; no built-in default is assumed). */
function parseNumberField(value: string): number | undefined {
  const n = Number(value)
  if (value.trim() === '' || Number.isNaN(n) || n < 0) return undefined
  return Math.floor(n)
}

function templateCode(config: ProviderUsageConfig, type: string): string {
  return config.templates.find(template => template.type === type)?.code ?? ''
}

/** Seed the form's script + template the way cc-switch does when the panel
 *  opens: a saved script wins (filling a missing coding-plan id from the base
 *  URL); otherwise the host is detected — coding plan, then balance — and
 *  everything else lands on the General template with its preset code. */
function seedScript(
  provider: UsagePanelProvider | null,
  saved: UsageScript | undefined,
  config: ProviderUsageConfig,
): UsageScript {
  const base: UsageScript = {
    ...config.defaults,
    ...(saved ?? {}),
    enabled: saved?.enabled ?? config.defaults.enabled ?? false,
  }
  const url = provider?.baseUrl ?? ''
  if (provider?.providerType === 'github_copilot') {
    const copilot = templateTypeFor(config, 'GITHUB_COPILOT')
    return copilot === undefined ? base : { ...base, templateType: copilot }
  }
  if (!saved) {
    const plan = detectUsageProvider(config.codingPlans, url)
    if (plan && config.codingPlanTemplate !== undefined) {
      return { ...base, enabled: true, templateType: config.codingPlanTemplate, codingPlanProvider: plan.id }
    }
    if (config.balanceTemplate !== undefined && detectUsageProvider(config.balances, url)) {
      return { ...base, templateType: config.balanceTemplate }
    }
    const general = templateTypeFor(config, 'GENERAL')
    return general === undefined ? base : { ...base, templateType: general, code: templateCode(config, general) }
  }
  if (saved.templateType !== undefined) {
    if (saved.templateType === config.codingPlanTemplate && !saved.codingPlanProvider) {
      const detected = detectUsageProvider(config.codingPlans, url)?.id ?? config.codingPlans.at(0)?.id
      return detected === undefined ? base : { ...base, codingPlanProvider: detected }
    }
    return base
  }
  // Legacy rows predate `templateType`: recover it from the fields the old
  // templates filled in, then fall through to General like cc-switch.
  const inferred = templateTypeFor(config, saved.accessToken || saved.userId ? 'NEW_API' : 'GENERAL')
  return inferred === undefined
    ? base
    : { ...base, templateType: inferred, code: base.code || templateCode(config, inferred) }
}

export function UsageScriptModal({
  provider,
  script: saved,
  open,
  onClose,
  onSaved,
}: {
  provider: UsagePanelProvider | null
  script: UsageScript | undefined
  open: boolean
  onClose: () => void
  onSaved: () => void
}): React.JSX.Element {
  const config = useUsageConfig()
  const t = useT(NS)
  if (config === undefined) {
    return (
      <FormModal
        open={open}
        onOpenChange={onClose}
        title={provider ? t('usageModal.titleWithProvider', { name: provider.displayName }) : t('usageModal.title')}
        size="lg"
        phase="idle"
        error={null}
        onConfirm={() => {}}
        readOnly
        noEnterSubmit
      >
        <div className={sc('cp-card')}>
          <span className={sc('cp-hint')}>{t('usageModal.configMissing')}</span>
        </div>
      </FormModal>
    )
  }
  return <UsageScriptForm provider={provider} script={saved} open={open} onClose={onClose} onSaved={onSaved} config={config} />
}

function UsageScriptForm({
  provider,
  script: saved,
  open,
  onClose,
  onSaved,
  config,
}: {
  provider: UsagePanelProvider | null
  script: UsageScript | undefined
  open: boolean
  onClose: () => void
  onSaved: () => void
  config: ProviderUsageConfig
}): React.JSX.Element {
  const queryClient = useQueryClient()
  const t = useT(NS)
  const s = (key: string): string => config.strings[key] ?? key
  const [script, setScript] = useState<UsageScript>(() => seedScript(provider, saved, config))

  const template = script.templateType ?? config.templates.at(0)?.type ?? ''
  const templateMeta = config.templates.find(item => item.type === template)
  const isNative = templateMeta?.native ?? false
  const templateIssue = isNative || !script.enabled ? null : validateTemplate(script.code ?? '')
  const isCopilot = provider?.providerType === 'github_copilot'
  const isOfficialSubscription = templateMeta?.key === 'OFFICIAL_SUBSCRIPTION'
  const isNewApi = templateMeta?.key === 'NEW_API'
  const needsCredentials =
    templateMeta?.key === 'GENERAL' || templateMeta?.key === 'NEW_API' || templateMeta?.key === 'SUB2API'
  const isCodingPlan = config.codingPlanTemplate !== undefined && template === config.codingPlanTemplate
  const isBalance = config.balanceTemplate !== undefined && template === config.balanceTemplate

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      if (!provider) throw new Error(t('usageModal.noProvider'))
      if (!isNative && script.enabled && !(script.code ?? '').trim()) throw new Error(s('usageScript.scriptEmpty'))
      if (!isNative && script.enabled && templateIssue !== null) throw new Error(templateDiagnosticText(templateIssue, t))
      const r = await saveProviderUsage(provider.id, script)
      if ('error' in r) throw new Error(r.error)
      await queryClient.invalidateQueries({ queryKey: usageKeys.script(provider.id) })
      onSaved()
    },
    onComplete: onClose,
    onError: (msg) => { bus.emit('ui:toast', { text: msg, durationMs: 5000 }) },
  })

  // Re-seed on every open, and clear the save phase — without the forced
  // reset a reopen after a successful save keeps `success` latched, which
  // both labels the button 已保存 and makes submit() a no-op. Deps are the
  // stable strings, not `saved`: the parent rebuilds that object on every
  // data fetch, and a reference dep would wipe in-progress edits mid-typing.
  const savedKey = JSON.stringify(saved ?? null)
  useEffect(() => {
    if (!open) return
    reset(true)
    setScript(seedScript(provider, saved, config))
  }, [open, provider?.id, savedKey, reset, config])

  /** Picking a template reseeds its script (empty for the native ones). */
  const applyTemplate = (name: string): void => {
    setScript(s => ({ ...s, templateType: name, code: templateCode(config, name) }))
  }

  const templates = config.templates.filter(({ key }) => {
    if (isCopilot) return key === 'GITHUB_COPILOT'
    if (isOfficialSubscription) return key === 'OFFICIAL_SUBSCRIPTION'
    return key !== 'GITHUB_COPILOT' && key !== 'OFFICIAL_SUBSCRIPTION'
  })

  const patch = (p: Partial<UsageScript>): void => { setScript(s => ({ ...s, ...p })) }
  const defaultTimeout = config.defaults.timeout
  const defaultInterval = config.defaults.autoQueryInterval

  return (
    <FormModal
      open={open}
      onOpenChange={onClose}
      title={`${s('usageScript.title')} - ${provider?.displayName ?? ''}`}
      size="lg"
      phase={phase}
      error={error}
      onConfirm={() => void submit()}
      idleLabel={s('usageScript.saveConfig')}
      hint={s('usageScript.saveConfig')}
      idleHint=""
      noEnterSubmit
    >
      <div className={sc('cp-card is-row')}>
        <span className={sc('cp-card-title')}>{s('usageScript.enableUsageQuery')}</span>
        <Toggle
          checked={script.enabled}
          onCheckedChange={(on) => { patch({ enabled: on }) }}
          label={s('usageScript.enableUsageQuery')}
        />
      </div>

      {script.enabled ? (
        <>
          <div className={sc('cp-card')}>
            <span className={sc('cp-card-title')}>{s('usageScript.presetTemplate')}</span>
            <div className={sc('cp-templates')}>
              {templates.map(({ type, label }) => (
                <button
                  key={type}
                  type="button"
                  className={sc(`cp-template${template === type ? ' is-selected' : ''}`)}
                  onClick={() => { applyTemplate(type) }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {templateMeta?.key === 'CUSTOM' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.supportedVariables')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.variablesHint')}</span>
              <div className={sc('cp-grid')}>
                <Field label={t('form.apiKey')}>
                  <TextInput
                    value={script.apiKey ?? ''}
                    placeholder={s('usageScript.apiKeyPlaceholder')}
                    onValueChange={(v) => { patch({ apiKey: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={s('usageScript.baseUrl')}>
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder={provider?.baseUrl ?? ''}
                    onValueChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={s('usageScript.accessToken')}>
                  <TextInput
                    value={script.accessToken ?? ''}
                    placeholder={s('usageScript.accessTokenPlaceholder')}
                    onValueChange={(v) => { patch({ accessToken: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={s('usageScript.userId')}>
                  <TextInput
                    value={script.userId ?? ''}
                    placeholder={s('usageScript.userIdPlaceholder')}
                    onValueChange={(v) => { patch({ userId: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {isCodingPlan ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>{s('usageScript.tokenPlanHint')}</span>
              <div className={sc('cp-templates')}>
                {config.codingPlans.map(plan => (
                  <button
                    key={plan.id}
                    type="button"
                    className={sc(`cp-template${script.codingPlanProvider === plan.id ? ' is-selected' : ''}`)}
                    onClick={() => { patch({ codingPlanProvider: plan.id }) }}
                  >
                    {plan.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {isBalance ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>{s('usageScript.balanceHint')}</span>
            </div>
          ) : null}

          {isOfficialSubscription ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>{s('usageScript.officialSubscriptionHint')}</span>
            </div>
          ) : null}

          {templateMeta?.key === 'GITHUB_COPILOT' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>{s('usageScript.copilotAutoAuth')}</span>
            </div>
          ) : null}

          {needsCredentials ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.credentialsConfig')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.credentialsHint')}</span>
              <div className={sc('cp-grid')}>
                <Field label={s('usageScript.baseUrl')}>
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder={s('usageScript.baseUrlPlaceholder')}
                    onValueChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={`${t('form.apiKey')} (${s('usageScript.optional')})`}>
                  <TextInput
                    type="password"
                    value={script.apiKey ?? ''}
                    placeholder={s('usageScript.apiKeyPlaceholder')}
                    onValueChange={(v) => { patch({ apiKey: v }) }}
                    className="is-mono"
                  />
                </Field>
                {isNewApi ? (
                  <>
                    <Field label={s('usageScript.accessToken')}>
                      <TextInput
                        type="password"
                        value={script.accessToken ?? ''}
                        placeholder={s('usageScript.accessTokenPlaceholder')}
                        onValueChange={(v) => { patch({ accessToken: v }) }}
                        className="is-mono"
                      />
                    </Field>
                    <Field label={s('usageScript.userId')}>
                      <TextInput
                        value={script.userId ?? ''}
                        placeholder={s('usageScript.userIdPlaceholder')}
                        onValueChange={(v) => { patch({ userId: v }) }}
                        className="is-mono"
                      />
                    </Field>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {script.codingPlanProvider === 'zenmux' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.credentialsConfig')}</span>
              <div className={sc('cp-grid')}>
                <Field label={s('usageScript.baseUrl')}>
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder={s('usageScript.baseUrlPlaceholder')}
                    onValueChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={t('form.apiKey')}>
                  <TextInput
                    type="password"
                    value={script.apiKey ?? ''}
                    placeholder={s('usageScript.apiKeyPlaceholder')}
                    onValueChange={(v) => { patch({ apiKey: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {script.codingPlanProvider === 'volcengine' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.credentialsConfig')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.volcengineAkSkHint')}</span>
              <div className={sc('cp-grid')}>
                <Field label={s('usageScript.accessKeyId')}>
                  <TextInput
                    value={script.accessKeyId ?? ''}
                    onValueChange={(v) => { patch({ accessKeyId: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={s('usageScript.secretAccessKey')}>
                  <TextInput
                    type="password"
                    value={script.secretAccessKey ?? ''}
                    onValueChange={(v) => { patch({ secretAccessKey: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {script.codingPlanProvider === 'zhipu_team' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.credentialsConfig')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.zhipuTeamHint')}</span>
              <div className={sc('cp-grid')}>
                <Field label={s('usageScript.organizationId')}>
                  <TextInput
                    value={script.teamOrganizationId ?? ''}
                    placeholder={s('usageScript.organizationIdPlaceholder')}
                    onValueChange={(v) => { patch({ teamOrganizationId: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label={s('usageScript.projectId')}>
                  <TextInput
                    value={script.teamProjectId ?? ''}
                    placeholder={s('usageScript.projectIdPlaceholder')}
                    onValueChange={(v) => { patch({ teamProjectId: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          <div className={sc('cp-card')}>
            <div className={sc('cp-grid')}>
              <Field label={s('usageScript.timeoutSeconds')} hint={s('usageScript.timeoutHint')}>
                <TextInput
                  value={script.timeout != null ? String(script.timeout) : ''}
                  placeholder={defaultTimeout !== undefined ? String(defaultTimeout) : ''}
                  onValueChange={(v) => { patch({ timeout: parseNumberField(v) }) }}
                />
              </Field>
              <Field label={s('usageScript.autoQueryInterval')} hint={s('usageScript.autoQueryIntervalHint')}>
                <TextInput
                  value={script.autoQueryInterval != null ? String(script.autoQueryInterval) : ''}
                  placeholder={defaultInterval !== undefined ? String(defaultInterval) : ''}
                  onValueChange={(v) => { patch({ autoQueryInterval: parseNumberField(v) }) }}
                />
              </Field>
            </div>
          </div>

          {!isNative ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.extractorCode')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.extractorHint')}</span>
              <CodeEditor
                id="usage-script-code"
                value={script.code ?? ''}
                onValueChange={(code) => { patch({ code }) }}
                language="javascript"
                height="360px"
              />
              <span className={sc('cp-hint')}>{t('usageScript.templateHint')}</span>
              {templateIssue !== null ? (
                <span className={sc('cp-error')} role="alert">{templateDiagnosticText(templateIssue, t)}</span>
              ) : null}
            </div>
          ) : null}

          {!isNative ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>{s('usageScript.scriptHelp')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.tip1')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.tip2')}</span>
              <span className={sc('cp-hint')}>{s('usageScript.tip3')}</span>
            </div>
          ) : null}
        </>
      ) : null}
    </FormModal>
  )
}
