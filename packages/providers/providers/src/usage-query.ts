import { errorMessage } from '@lucky/util-core/errors.js'
/** Usage-query dispatcher. Provider-source adapters registered on
 *  `@lucky/registry` answer the templates they implement; every other template
 *  runs the provider's own JS generically. Transport failures propagate so the
 *  client can retry and keep its last good value; deterministic failures come
 *  back as `success: false` carrying their own message. */
import type { UsageScript } from '@lucky/settings'
import { registeredRegistryAdapters, type ProviderUsageConfig } from '@lucky/registry'
import { UsageTransientError, executeUsageScript, type UsageVars } from './usage-script.js'
import type { UsageData, UsageProvider, UsageResult } from './usage-types.js'

export type { UsageData, UsageProvider, UsageResult } from './usage-types.js'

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

/** First registered source that ships a usage configuration (defaults and
 *  template metadata are the source's data, never the core's). */
function adapterUsageConfig(): ProviderUsageConfig | undefined {
  for (const [, adapter] of registeredRegistryAdapters()) {
    if (adapter.usageConfig === undefined) continue
    const config = adapter.usageConfig()
    if (config !== undefined) return config
  }
  return undefined
}

/** The JS-script path: run the provider's script against its own credentials. */
async function scriptUsage(
  provider: UsageProvider,
  script: UsageScript,
  signal: AbortSignal | undefined,
  config: ProviderUsageConfig | undefined,
): Promise<UsageResult> {
  const timeout = script.timeout ?? config?.defaults.timeout
  if (typeof timeout !== 'number') throw new Error('缺少 timeout 配置')
  const allowArbitraryUrl = script.templateType !== undefined
    && config?.templates.some(template => template.type === script.templateType && template.freeform) === true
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
    timeout,
    allowArbitraryUrl,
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
    for (const [, adapter] of registeredRegistryAdapters()) {
      if (adapter.usageQuery === undefined) continue
      const result = await adapter.usageQuery(provider, script, signal)
      if (result !== undefined) return result
    }
    if ((script.code ?? '').trim() === '') {
      const template = script.templateType === undefined ? '' : `（模板 ${script.templateType}）`
      return { success: false, error: `未注册的用量查询适配器${template}` }
    }
    return await scriptUsage(provider, script, signal, adapterUsageConfig())
  } catch (e) {
    if (e instanceof UsageTransientError) throw e
    return { success: false, error: e instanceof Error ? errorMessage(e) : String(e) }
  }
}
