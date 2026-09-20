import { errorMessage } from '@lucky/util-core/errors.js'
/** Usage-query dispatcher — port of cc-switch's `services/provider/usage.rs`
 *  plus the token-plan and balance branches of its query command. The native
 *  templates are answered by dedicated host queries (coding plan, balance);
 *  every other template runs the provider's own JS. Transport failures
 *  propagate so the client can retry and keep its last good value;
 *  deterministic failures come back as `success: false` carrying their own
 *  message. */
import type { UsageScript } from '@lucky/settings'
import { TEMPLATE_TYPES } from '@lucky/settings'
import { getBalance } from './balance.js'
import { getCodingPlanQuota } from './coding-plan.js'
import { UsageTransientError, executeUsageScript, type UsageVars } from './usage-script.js'

/** One usage row (cc-switch `UsageData`). */
export interface UsageData {
  planName?: string | null
  extra?: string | null
  isValid?: boolean | null
  invalidMessage?: string | null
  total?: number | null
  used?: number | null
  remaining?: number | null
  unit?: string | null
}

/** The wire shape both the script and the native paths answer with. */
export interface UsageResult {
  success: boolean
  data?: UsageData[]
  error?: string
}

/** Provider fields the query reads. */
export interface UsageProvider {
  baseUrl: string
  apiKey: string
}

/** Script values win when non-empty, otherwise the provider's own. The base URL
 *  is trimmed of its trailing slash so `{{baseUrl}}/path` never doubles it. */
export function resolveScriptCredentials(
  provider: UsageProvider,
  script: UsageScript,
): { apiKey: string; baseUrl: string } {
  const apiKey = script.apiKey?.trim() || provider.apiKey
  const baseUrl = script.baseUrl?.trim().replace(/\/+$/, '') || provider.baseUrl
  return { apiKey, baseUrl }
}

/** Coding-plan tiers → usage rows. ZenMux reports USD alongside the percent, so
 *  its rows carry a JSON `extra` the frontend decodes into a tier; every other
 *  provider puts the ISO reset time straight in `extra`. */
async function codingPlanUsage(
  provider: UsageProvider,
  script: UsageScript,
  signal?: AbortSignal,
): Promise<UsageResult> {
  const { apiKey, baseUrl } = resolveScriptCredentials(provider, script)
  const quota = await getCodingPlanQuota(
    {
      baseUrl,
      apiKey,
      codingPlanProvider: script.codingPlanProvider,
      accessKeyId: script.accessKeyId,
      secretAccessKey: script.secretAccessKey,
      teamOrganizationId: script.teamOrganizationId,
      teamProjectId: script.teamProjectId,
    },
    signal,
  )

  if (!quota.success) return { success: false, error: quota.error ?? undefined }

  const hasUsd = quota.tiers.some(t => t.usedValueUsd != null)
  const planLabel = quota.credentialMessage?.split(' ')[0]
  let first = true

  const data: UsageData[] = quota.tiers.map((tier) => {
    const used = tier.utilization
    let extra: string | null
    if (hasUsd) {
      const payload: Record<string, unknown> = { resetsAt: tier.resetsAt }
      if (tier.usedValueUsd != null) payload.usedValueUsd = tier.usedValueUsd
      if (tier.maxValueUsd != null) payload.maxValueUsd = tier.maxValueUsd
      if (first && planLabel) payload.planLabel = `ZenMux·${planLabel.toUpperCase()}`
      first = false
      extra = JSON.stringify(payload)
    } else {
      extra = tier.resetsAt
    }
    return {
      planName: tier.name,
      remaining: 100 - used,
      total: 100,
      used,
      unit: '%',
      isValid: true,
      invalidMessage: null,
      extra,
    }
  })

  return { success: true, data }
}

/** The JS-script path: run the provider's script against its own credentials. */
async function scriptUsage(
  provider: UsageProvider,
  script: UsageScript,
  signal?: AbortSignal,
): Promise<UsageResult> {
  const { apiKey, baseUrl } = resolveScriptCredentials(provider, script)
  const vars: UsageVars = {
    apiKey,
    baseUrl,
    accessToken: script.accessToken,
    userId: script.userId,
  }
  const raw = await executeUsageScript(
    script.code ?? '',
    vars,
    script.timeout ?? 10,
    script.templateType,
    signal,
  )
  const rows = (Array.isArray(raw) ? raw : [raw]) as UsageData[]
  return { success: true, data: rows }
}

/** Query one provider's usage from its saved script configuration. */
export async function queryProviderUsage(
  provider: UsageProvider,
  script: UsageScript | undefined,
  signal?: AbortSignal,
): Promise<UsageResult> {
  if (!script?.enabled) return { success: false, error: '用量查询未启用' }
  try {
    if (script.templateType === TEMPLATE_TYPES.TOKEN_PLAN) return await codingPlanUsage(provider, script, signal)
    // Balance reads the provider's own key, not the script's overrides — the
    // modal hides those fields for this template (cc-switch's native path).
    if (script.templateType === TEMPLATE_TYPES.BALANCE) return await getBalance(provider.baseUrl, provider.apiKey, signal)
    return await scriptUsage(provider, script, signal)
  } catch (e) {
    if (e instanceof UsageTransientError) throw e
    return { success: false, error: e instanceof Error ? errorMessage(e) : String(e) }
  }
}
