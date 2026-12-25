/** cc-switch's native usage-query implementation: the coding-plan and balance
 *  templates are answered by the ported endpoints; the detection tables come
 *  from the installed cc-switch app's extracted assets. */
import type {
  ProviderUsageConfig,
  UsageData,
  UsageProvider,
  UsageResult,
  UsageScript,
} from '@lucky/providers/usage-types.js'
import { resolveScriptCredentials } from '@lucky/providers/usage-query.js'
import { getBalance, isSupportedBalanceProvider } from './balance.js'
import { detectUsageProvider } from './cc-switch.js'
import { codingPlanUsageFor, getCodingPlanQuota } from './coding-plan.js'

/** Coding-plan tiers → usage rows. ZenMux reports USD alongside the percent, so
 *  its rows carry a JSON `extra` the frontend decodes into a tier; every other
 *  provider puts the ISO reset time straight in `extra`. */
async function codingPlanUsage(
  provider: UsageProvider,
  script: UsageScript,
  signal: AbortSignal | undefined,
  codingPlans: ProviderUsageConfig['codingPlans'],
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
    codingPlans,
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

/** Answer one of cc-switch's native templates (the template ids come from the
 *  extracted config); undefined lets another adapter or the generic script
 *  executor take the template. */
export async function nativeUsageQuery(
  provider: UsageProvider,
  script: UsageScript,
  signal: AbortSignal | undefined,
  config: ProviderUsageConfig,
): Promise<UsageResult | undefined> {
  if (script.templateType !== undefined && script.templateType === config.codingPlanTemplate) {
    return await codingPlanUsage(provider, script, signal, config.codingPlans)
  }
  // Balance reads the provider's own key, not the script's overrides — the
  // modal hides those fields for this template (cc-switch's native path).
  if (script.templateType !== undefined && script.templateType === config.balanceTemplate) {
    return await getBalance(provider.baseUrl, provider.apiKey, config.balances, signal)
  }
  return undefined
}

/** Usage-script config to seed on a freshly added provider: a detected coding
 *  plan, else a balance provider cc-switch enables by default. */
export function usageScriptDefaults(baseUrl: string, config: ProviderUsageConfig): UsageScript | undefined {
  const plan = codingPlanUsageFor(baseUrl, config.codingPlans, config.codingPlanTemplate)
  if (plan !== undefined) return plan.usage_script
  const balance = detectUsageProvider(config.balances, baseUrl)
  if (
    balance?.enabledByDefault === true
    && isSupportedBalanceProvider(balance.id)
    && config.balanceTemplate !== undefined
  ) {
    return { enabled: true, templateType: config.balanceTemplate, code: '' }
  }
  return undefined
}
