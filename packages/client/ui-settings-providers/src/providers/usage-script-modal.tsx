// Usage-query configuration panel — port of cc-switch's `UsageScriptModal`.
// Opened per provider from its row; what it saves is what that row's
// `UsageFooter` runs. The native templates carry no script (the host answers
// them), so the extractor editor and the script help are hidden for those.

import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  CODING_PLAN_PROVIDERS,
  NATIVE_USAGE_TEMPLATES,
  TEMPLATE_TYPES,
  USAGE_SCRIPT_DEFAULTS,
  type UsageScript,
} from '@lucky/settings'
import { Field, TextInput, Toggle } from '@lucky/ui-primitives'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'
import { FormModal } from '@lucky/ui-components/form-modal/index.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { usageKeys } from './usage-query'
import { saveProviderUsage } from '@lucky/client-runtime/apis/providers.js'

const sc = makeScoped(css)

/** cc-switch's template scripts, verbatim apart from the two interpolated
 *  strings its i18n layer supplies. */
const PRESET_TEMPLATES: Record<string, string> = {
  [TEMPLATE_TYPES.CUSTOM]: `({
  request: {
    url: "",
    method: "GET",
    headers: {}
  },
  extractor: function(response) {
    return {
      remaining: 0,
      unit: "USD"
    };
  }
})`,
  [TEMPLATE_TYPES.GENERAL]: `({
  request: {
    url: "{{baseUrl}}/user/balance",
    method: "GET",
    headers: {
      "Authorization": "Bearer {{apiKey}}",
      "User-Agent": "lucky/1.0"
    }
  },
  extractor: function(response) {
    return {
      isValid: response.is_active || true,
      remaining: response.balance,
      unit: "USD"
    };
  }
})`,
  [TEMPLATE_TYPES.NEW_API]: `({
  request: {
    url: "{{baseUrl}}/api/user/self",
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer {{accessToken}}",
      "User-Agent": "lucky/1.0",
      "New-Api-User": "{{userId}}"
    },
  },
  extractor: function (response) {
    if (response.success && response.data) {
      return {
        planName: response.data.group || "默认套餐",
        remaining: response.data.quota / 500000,
        used: response.data.used_quota / 500000,
        total: (response.data.quota + response.data.used_quota) / 500000,
        unit: "USD",
      };
    }
    return {
      isValid: false,
      invalidMessage: response.message || "查询失败"
    };
  },
})`,
  [TEMPLATE_TYPES.GITHUB_COPILOT]: '',
  [TEMPLATE_TYPES.TOKEN_PLAN]: '',
  [TEMPLATE_TYPES.BALANCE]: '',
  [TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION]: '',
}

const TEMPLATE_LABELS: Record<string, string> = {
  [TEMPLATE_TYPES.CUSTOM]: '自定义',
  [TEMPLATE_TYPES.GENERAL]: '通用',
  [TEMPLATE_TYPES.NEW_API]: 'NewAPI',
  [TEMPLATE_TYPES.GITHUB_COPILOT]: 'GitHub Copilot',
  [TEMPLATE_TYPES.TOKEN_PLAN]: 'Coding Plan',
  [TEMPLATE_TYPES.BALANCE]: '余额查询',
  [TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION]: '官方订阅额度',
}

/** Balance providers, matched off the base URL (cc-switch's table). */
const BALANCE_PROVIDERS: Array<{ id: string; label: string; pattern: RegExp }> = [
  { id: 'deepseek', label: 'DeepSeek', pattern: /api\.deepseek\.com/i },
  { id: 'stepfun', label: 'StepFun', pattern: /api\.stepfun\.(ai|com)/i },
  { id: 'siliconflow', label: 'SiliconFlow', pattern: /api\.siliconflow\.(cn|com)/i },
  { id: 'openrouter', label: 'OpenRouter', pattern: /openrouter\.ai/i },
  { id: 'novita', label: 'Novita AI', pattern: /api\.novita\.ai/i },
]

/** Coding-plan hosts, in cc-switch's detection order. Mirrors the server's
 *  `detectCodingPlanProvider` substring scan (the same routing the query
 *  itself uses) so the template the modal picks matches the host that will
 *  answer it. Zhipu Team is absent by design: its base URL is identical to
 *  the personal plan's and must be chosen by hand. */
const CODING_PLAN_DETECT: Array<{ id: NonNullable<UsageScript['codingPlanProvider']>; pattern: RegExp }> = [
  { id: 'kimi', pattern: /api\.kimi\.com\/coding/i },
  { id: 'zhipu', pattern: /bigmodel\.cn|api\.z\.ai/i },
  { id: 'minimax', pattern: /api\.minimaxi?\.com|api\.minimax\.io/i },
  { id: 'zenmux', pattern: /zenmux\./i },
  { id: 'opencode_go', pattern: /opencode\.ai\/zen\/go/i },
  { id: 'volcengine', pattern: /volces\.com\/api\/(plan|coding)/i },
]

function detectCodingPlan(baseUrl: string | undefined): UsageScript['codingPlanProvider'] | null {
  const url = baseUrl ?? ''
  return CODING_PLAN_DETECT.find(p => p.pattern.test(url))?.id ?? null
}

const CODING_PLAN_LABELS: Record<string, string> = {
  kimi: 'Kimi For Coding',
  zhipu: 'Zhipu GLM（智谱）',
  zhipu_team: 'Zhipu GLM Team（智谱团队）',
  minimax: 'MiniMax',
  zenmux: 'ZenMux',
  volcengine: '火山方舟（Volcengine）',
  opencode_go: 'OpenCode Go',
}

/** One row of `providers.listProviders` — what this panel needs of it. */
export interface UsagePanelProvider {
  id: string
  displayName: string
  baseUrl: string
  apiKey: string
  providerType?: string
  category?: string
}

/** Clamp an interval field: blank/NaN → 0, non-integers floor, negatives 0. */
function clampInterval(value: string): number {
  const n = Number(value)
  if (Number.isNaN(n) || value.trim() === '') return 0
  return Math.max(0, Math.floor(n))
}

/** Timeout field: blank/NaN/negative → 10 (cc-switch's default). */
function clampTimeout(value: string): number {
  const n = Number(value)
  if (Number.isNaN(n) || value.trim() === '' || n < 0) return 10
  return Math.floor(n)
}

/** Seed the form's script + template the way cc-switch does when the panel
 *  opens: a saved script wins (filling a missing coding-plan id from the base
 *  URL); otherwise the host is detected — coding plan, then balance — and
 *  everything else lands on the General template with its preset code. */
function seedScript(provider: UsagePanelProvider | null, saved: UsageScript | undefined): UsageScript {
  const base: UsageScript = { ...USAGE_SCRIPT_DEFAULTS, ...(saved ?? {}) }
  const url = provider?.baseUrl
  if (provider?.providerType === 'github_copilot') return { ...base, templateType: TEMPLATE_TYPES.GITHUB_COPILOT }
  if (!saved) {
    const plan = detectCodingPlan(url)
    if (plan) return { ...base, enabled: true, templateType: TEMPLATE_TYPES.TOKEN_PLAN, codingPlanProvider: plan }
    if (BALANCE_PROVIDERS.some(b => b.pattern.test(url ?? ''))) {
      return { ...base, templateType: TEMPLATE_TYPES.BALANCE }
    }
    return { ...base, templateType: TEMPLATE_TYPES.GENERAL, code: PRESET_TEMPLATES[TEMPLATE_TYPES.GENERAL] }
  }
  if (saved.templateType) {
    return saved.templateType === TEMPLATE_TYPES.TOKEN_PLAN && !saved.codingPlanProvider
      ? { ...base, codingPlanProvider: detectCodingPlan(url) ?? 'kimi' }
      : base
  }
  // Legacy rows predate `templateType`: recover it from the fields the old
  // templates filled in, then fall through to General like cc-switch.
  const inferred = saved.accessToken || saved.userId ? TEMPLATE_TYPES.NEW_API : TEMPLATE_TYPES.GENERAL
  return { ...base, templateType: inferred, code: base.code || PRESET_TEMPLATES[inferred] }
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
  const queryClient = useQueryClient()
  const [script, setScript] = useState<UsageScript>(() => seedScript(provider, saved))

  const template = script.templateType ?? TEMPLATE_TYPES.CUSTOM
  const isNative = NATIVE_USAGE_TEMPLATES.includes(template)
  const isCopilot = provider?.providerType === 'github_copilot'
  const isOfficialSubscription = template === TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION
  const balanceDetected = useMemo(() => {
    const url = provider?.baseUrl ?? ''
    const hit = BALANCE_PROVIDERS.find(b => b.pattern.test(url))
    return hit?.label ?? null
  }, [provider?.baseUrl])

  const { phase, error, submit, reset } = useSaveAction({
    action: async () => {
      if (!provider) throw new Error('未选择 provider')
      if (!isNative && script.enabled && !(script.code ?? '').trim()) throw new Error('脚本内容不能为空')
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
    setScript(seedScript(provider, saved))
  }, [open, provider?.id, savedKey, reset])

  /** Picking a template reseeds its script (empty for the native ones). */
  const applyTemplate = (name: string): void => {
    setScript(s => ({ ...s, templateType: name, code: PRESET_TEMPLATES[name] ?? '' })) }

  const templates = Object.keys(PRESET_TEMPLATES).filter((name) => {
    if (isCopilot) return name === TEMPLATE_TYPES.GITHUB_COPILOT
    if (isOfficialSubscription) return name === TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION
    return name !== TEMPLATE_TYPES.GITHUB_COPILOT && name !== TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION
  })

  const patch = (p: Partial<UsageScript>): void => { setScript(s => ({ ...s, ...p })) }

  return (
    <FormModal
      open={open}
      onClose={onClose}
      title={`用量查询 - ${provider?.displayName ?? ''}`}
      size="lg"
      phase={phase}
      error={error}
      submit={() => void submit()}
      idleLabel="保存"
      hint="保存"
      idleHint="保存后在该 provider 卡片上生效"
      noEnterSubmit
    >
      <div className={sc('cp-card is-row')}>
        <span className={sc('cp-card-title')}>启用用量查询</span>
        <Toggle checked={script.enabled} onChange={(on) => { patch({ enabled: on }) }} label="" />
      </div>

      {script.enabled ? (
        <>
          <div className={sc('cp-card')}>
            <span className={sc('cp-card-title')}>预设模板</span>
            <div className={sc('cp-templates')}>
              {templates.map(name => (
                <button
                  key={name}
                  type="button"
                  className={sc(`cp-template${template === name ? ' is-selected' : ''}`)}
                  onClick={() => { applyTemplate(name) }}
                >
                  {TEMPLATE_LABELS[name] ?? name}
                </button>
              ))}
            </div>
          </div>

          {template === TEMPLATE_TYPES.CUSTOM ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>
                可用变量：{'{{baseUrl}}'} {'{{apiKey}}'} {'{{accessToken}}'} {'{{userId}}'} · 脚本只负责构造 request 与
                extractor，请求由宿主发出
              </span>
              <div className={sc('cp-grid')}>
                <Field label="API Key">
                  <TextInput value={script.apiKey ?? ''} onChange={(v) => { patch({ apiKey: v }) }} className="is-mono" />
                </Field>
                <Field label="Base URL">
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder={provider?.baseUrl ?? ''}
                    onChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="Access Token">
                  <TextInput
                    value={script.accessToken ?? ''}
                    onChange={(v) => { patch({ accessToken: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="用户 ID">
                  <TextInput value={script.userId ?? ''} onChange={(v) => { patch({ userId: v }) }} className="is-mono" />
                </Field>
              </div>
            </div>
          ) : null}

          {template === TEMPLATE_TYPES.TOKEN_PLAN ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>
                套餐额度由服务端直连供应商用量接口查询 · 智谱团队版必须手动选择（其地址与个人版相同）
              </span>
              <div className={sc('cp-templates')}>
                {CODING_PLAN_PROVIDERS.map(id => (
                  <button
                    key={id}
                    type="button"
                    className={sc(`cp-template${script.codingPlanProvider === id ? ' is-selected' : ''}`)}
                    onClick={() => { patch({ codingPlanProvider: id }) }}
                  >
                    {CODING_PLAN_LABELS[id] ?? id}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {template === TEMPLATE_TYPES.BALANCE ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>
                {balanceDetected
                  ? `已识别供应商：${balanceDetected} · 余额由服务端直接查询`
                  : '未识别余额供应商 · 该模板按 Base URL 匹配已知供应商'}
              </span>
            </div>
          ) : null}

          {template === TEMPLATE_TYPES.OFFICIAL_SUBSCRIPTION ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>官方订阅额度 · 使用 CLI / OAuth 凭据调用官方接口</span>
            </div>
          ) : null}

          {template === TEMPLATE_TYPES.GITHUB_COPILOT ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-hint')}>GitHub Copilot 额度 · 使用本机已登录的凭据查询</span>
            </div>
          ) : null}

          {template === TEMPLATE_TYPES.GENERAL || template === TEMPLATE_TYPES.NEW_API ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>凭证配置</span>
              <span className={sc('cp-hint')}>留空则使用该 provider 自己的 Base URL 与 API Key</span>
              <div className={sc('cp-grid')}>
                <Field label="Base URL">
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder={provider?.baseUrl ?? ''}
                    onChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="API Key">
                  <TextInput
                    type="password"
                    value={script.apiKey ?? ''}
                    placeholder="留空使用 provider 的 Key"
                    onChange={(v) => { patch({ apiKey: v }) }}
                    className="is-mono"
                  />
                </Field>
                {template === TEMPLATE_TYPES.NEW_API ? (
                  <>
                    <Field label="Access Token">
                      <TextInput
                        type="password"
                        value={script.accessToken ?? ''}
                        onChange={(v) => { patch({ accessToken: v }) }}
                        className="is-mono"
                      />
                    </Field>
                    <Field label="用户 ID">
                      <TextInput
                        value={script.userId ?? ''}
                        onChange={(v) => { patch({ userId: v }) }}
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
              <span className={sc('cp-card-title')}>凭证配置</span>
              <div className={sc('cp-grid')}>
                <Field label="查询地址">
                  <TextInput
                    value={script.baseUrl ?? ''}
                    placeholder="https://api.zenmux.com/v1/…"
                    onChange={(v) => { patch({ baseUrl: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="API Key">
                  <TextInput
                    type="password"
                    value={script.apiKey ?? ''}
                    placeholder="sk-…"
                    onChange={(v) => { patch({ apiKey: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {script.codingPlanProvider === 'volcengine' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>凭证配置</span>
              <span className={sc('cp-hint')}>火山控制面 AK/SK · 与推理 API Key 是两套凭据</span>
              <div className={sc('cp-grid')}>
                <Field label="AccessKey ID">
                  <TextInput
                    value={script.accessKeyId ?? ''}
                    placeholder="AKLT…"
                    onChange={(v) => { patch({ accessKeyId: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="Secret AccessKey">
                  <TextInput
                    type="password"
                    value={script.secretAccessKey ?? ''}
                    placeholder="••••••••"
                    onChange={(v) => { patch({ secretAccessKey: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {script.codingPlanProvider === 'zhipu_team' ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>凭证配置</span>
              <div className={sc('cp-grid')}>
                <Field label="组织 ID">
                  <TextInput
                    value={script.teamOrganizationId ?? ''}
                    onChange={(v) => { patch({ teamOrganizationId: v }) }}
                    className="is-mono"
                  />
                </Field>
                <Field label="项目 ID">
                  <TextInput
                    value={script.teamProjectId ?? ''}
                    onChange={(v) => { patch({ teamProjectId: v }) }}
                    className="is-mono"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          <div className={sc('cp-card')}>
            <div className={sc('cp-grid')}>
              <Field label="超时" hint="秒 · 请求超时（2-30 之间生效）">
                <TextInput
                  value={script.timeout != null ? String(script.timeout) : ''}
                  placeholder="10"
                  onChange={(v) => { patch({ timeout: clampTimeout(v) }) }}
                />
              </Field>
              <Field label="自动查询间隔" hint="分钟 · 0 表示仅手动查询">
                <TextInput
                  value={script.autoQueryInterval != null ? String(script.autoQueryInterval) : ''}
                  placeholder="5"
                  onChange={(v) => { patch({ autoQueryInterval: clampInterval(v) }) }}
                />
              </Field>
            </div>
          </div>

          {!isNative ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>提取器代码</span>
              <CodeEditor
                id="usage-script-code"
                value={script.code ?? ''}
                onChange={(code) => { patch({ code }) }}
                language="javascript"
                height="360px"
              />
            </div>
          ) : null}

          {!isNative ? (
            <div className={sc('cp-card')}>
              <span className={sc('cp-card-title')}>脚本格式</span>
              <pre className={sc('cp-pre')}>{`({
  request: {
    url: "{{baseUrl}}/api/usage",
    method: "POST",
    headers: {
      "Authorization": "Bearer {{apiKey}}"
    }
  },
  extractor: function (response) {
    return { remaining: response.balance, unit: "USD" };
  }
})`}</pre>
              <span className={sc('cp-hint')}>
                脚本只构造请求与提取函数，网络请求由宿主发出 · 非自定义模板下请求必须与 Base URL 同源且为 HTTPS
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </FormModal>
  )
}
