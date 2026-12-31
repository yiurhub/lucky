// react-query layer for one provider's usage query — port of cc-switch's
// `useUsageQuery` + `resolveDisplayUsage`. A transient failure (network,
// timeout, 5xx, 429) keeps the last good value on screen for ten minutes; a
// deterministic one (auth, empty key, 4xx) both shows immediately and drops the
// snapshot, so a later blip cannot resurrect a value that is no longer true.
import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import type { UsageResult } from '@lucky/api-types'
import type { ProviderUsageConfig, UsageDetector } from '@lucky/providers/usage-types.js'
import { renderTemplate } from '@lucky/util-core/template.js'
import { providerUsageConfig, queryProviderUsage } from '@lucky/client-runtime/apis/providers.js'

const USAGE_CONFIG_KEY = ['providerUsageConfig'] as const

/** Usage-query configuration extracted by the provider source (templates,
 *  detector tables, display strings); one shared react-query cache entry. */
export function useUsageConfig(): ProviderUsageConfig | undefined {
  const query = useQuery({
    queryKey: USAGE_CONFIG_KEY,
    queryFn: providerUsageConfig,
    staleTime: 60_000,
    retry: 1,
  })
  return query.data ?? undefined
}

/** Run a provider source's extracted base-URL detector table in order. */
export function detectUsageProvider(detectors: readonly UsageDetector[], value: string): UsageDetector | undefined {
  for (const detector of detectors) {
    if (detector.pattern === null) continue
    if (new RegExp(detector.pattern.source, detector.pattern.flags).test(value)) return detector
  }
  return undefined
}

/** Template type id the source's extracted config exposes under one enum key. */
export function templateTypeFor(config: ProviderUsageConfig | undefined, key: string): string | undefined {
  return config?.templates.find(template => template.key === key)?.type
}

/** Fill `{{name}}` placeholders in cc-switch display templates; absent variables render empty. */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return renderTemplate(template, vars, { missing: 'empty' })
}

/** How long a last-good value outlives the failure that followed it. */
export const KEEP_LAST_GOOD_MS = 10 * 60 * 1000

export const usageKeys = {
  all: ['providerUsage'] as const,
  script: (providerId: string) => [...usageKeys.all, providerId] as const,
}

/** Transport-level wording (ours and cc-switch's own script path) plus the
 *  upstream 5xx/429 codes, which arrive folded into a `success: false` body. */
export function isTransientUsageError(result: UsageResult): boolean {
  if (result.success) return false
  const e = result.error?.toLowerCase() ?? ''
  if (!e) return false
  if (
    e.includes('network error') ||
    e.includes('request failed') ||
    e.includes('请求失败') ||
    e.includes('failed to read response') ||
    e.includes('读取响应失败')
  ) {
    return true
  }
  const match = e.match(/http\s+(\d{3})/)
  if (match) {
    const status = Number(match[1])
    return (status >= 500 && status <= 599) || status === 429
  }
  return false
}

interface LastGood {
  data: UsageResult
  at: number
}

/** Pure decision (clock injected). Returns the value to render, the timestamp
 *  its relative age counts from, and the snapshot to carry forward. */
export function resolveDisplayUsage(
  raw: UsageResult | undefined,
  dataUpdatedAt: number,
  prevLastGood: LastGood | null,
  now: number,
  options: { rejected?: boolean; keepMs?: number } = {},
): { data: UsageResult | undefined; lastQueriedAt: number | null; lastGood: LastGood | null } {
  const { rejected = false, keepMs = KEEP_LAST_GOOD_MS } = options

  if (rejected && raw?.success) {
    // A reject leaves react-query holding the previous success; that value is
    // stale, so it gets the same window — anchored to when it actually landed.
    const lastGood = { data: raw, at: dataUpdatedAt || now }
    if (now - lastGood.at < keepMs) return { data: raw, lastQueriedAt: lastGood.at, lastGood }
    return { data: undefined, lastQueriedAt: lastGood.at, lastGood }
  }

  let lastGood = prevLastGood
  if (raw?.success) lastGood = { data: raw, at: dataUpdatedAt || now }
  else if (raw && !isTransientUsageError(raw)) lastGood = null

  let data = raw
  let lastQueriedAt = dataUpdatedAt || null
  if (raw && !raw.success && isTransientUsageError(raw) && lastGood && now - lastGood.at < keepMs) {
    data = lastGood.data
    lastQueriedAt = lastGood.at
  }
  return { data, lastQueriedAt, lastGood }
}

/** Bounded usage fan-out: the provider grid mounts one footer per row, and
 *  each used to run its script in parallel on first paint. Two at a time keeps
 *  the page responsive while still filling every footer. */
let usageSlots = 0
const usageQueue: Array<() => void> = []
async function withUsageSlot<T>(run: () => Promise<T>): Promise<T> {
  if (usageSlots >= 2) await new Promise<void>((resolve) => { usageQueue.push(resolve) })
  usageSlots += 1
  try {
    return await run()
  } finally {
    usageSlots -= 1
    usageQueue.shift()?.()
  }
}

export interface ProviderUsageState {
  usage: UsageResult | undefined
  loading: boolean
  /** True when the query itself failed (a transport rejection). */
  isError: boolean
  lastQueriedAt: number | null
  refetch: () => void
}

/** One provider's usage. `autoQueryInterval` is minutes; 0 disables polling.
 *  Only the row holding the default model passes a non-zero interval — every
 *  other enabled row asks once and then waits to be refreshed by hand. */
export function useProviderUsage(
  providerId: string,
  options: { enabled: boolean; autoQueryInterval?: number },
): ProviderUsageState {
  const { enabled, autoQueryInterval = 0 } = options
  const staleTime = autoQueryInterval > 0 ? autoQueryInterval * 60_000 : 5 * 60_000

  const query = useQuery<UsageResult>({
    queryKey: usageKeys.script(providerId),
    queryFn: async () => {
      const r = await withUsageSlot(() => queryProviderUsage(providerId))
      if ('error' in r) throw new Error(r.error)
      return r.result
    },
    enabled: enabled && providerId !== '',
    refetchInterval: autoQueryInterval > 0 ? Math.max(autoQueryInterval, 1) * 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: 1,
    retryDelay: 1500,
    staleTime,
    gcTime: 10 * 60_000,
  })

  const lastGoodRef = useRef<LastGood | null>(null)
  const resolved = resolveDisplayUsage(query.data, query.dataUpdatedAt, lastGoodRef.current, Date.now(), {
    rejected: query.isError,
  })
  lastGoodRef.current = resolved.lastGood

  return {
    usage: resolved.data,
    loading: query.isFetching,
    isError: query.isError,
    lastQueriedAt: resolved.lastQueriedAt,
    refetch: () => void query.refetch(),
  }
}
