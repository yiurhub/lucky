// react-query data layer for the usage panel — cc-switch parity: query keys
// carry the range/filters/page so the cache is precise, and the event socket
// invalidates on new usage rows. No polling: the backend pushes
// `usage:recorded` when a model call writes its row.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { daysForRange, resolveTrendRange, type TrendRange } from './shared'
import {
  usageAggregate,
  usageModelStats,
  usageProviderStats,
  usageRequestLogs,
  usageTrends,
} from '@lucky/client-runtime/apis/usage.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { t } from './locales.js'

export const usageKeys = {
  all: ['usage'] as const,
  aggregate: (range: TrendRange, scope: string) => [...usageKeys.all, 'aggregate', range, scope] as const,
  trends: (range: TrendRange, session?: string) => [...usageKeys.all, 'trends', range, session ?? ''] as const,
  requestLogs: (range: TrendRange, page: number, pageSize: number, statusCode?: number, session?: string) =>
    [...usageKeys.all, 'requestLogs', range, page, pageSize, statusCode ?? -1, session ?? ''] as const,
  providerStats: (range: TrendRange, session?: string) =>
    [...usageKeys.all, 'providerStats', range, session ?? ''] as const,
  modelStats: (range: TrendRange, session?: string) => [...usageKeys.all, 'modelStats', range, session ?? ''] as const,
}

/** 聚合（hero / 构成 / 热力图共用）。 */
export function useUsageAggregate(range: TrendRange, scope: string) {
  return useQuery({
    queryKey: usageKeys.aggregate(range, scope),
    queryFn: async () => {
      const r = await usageAggregate({
        days: daysForRange(range),
        session: scope === 'all' ? undefined : scope,
      })
      // The IPC read path resolves null on any backend failure; without this
      // the charts sit on their skeleton forever instead of erroring.
      if (!r) throw new Error(t('error.backendUnreachable'))
      return r
    },
  })
}

/** 趋势（≤24h 每小时，否则每天）——喂 recharts 趋势图。 */
export function useUsageTrends(range: TrendRange, session?: string) {
  return useQuery({
    queryKey: usageKeys.trends(range, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      const rows = await usageTrends({ startDate, endDate, session: session || undefined })
      // Null is the IPC's backend-failure signal, not an empty series —
      // folding it into [] made a dead backend read as 无数据.
      if (!rows) throw new Error(t('error.backendUnreachable'))
      return rows
    },
  })
}

/** 请求日志（分页）。 */
export function useRequestLogs(range: TrendRange, page: number, pageSize = 20, statusCode?: number, session?: string) {
  return useQuery({
    queryKey: usageKeys.requestLogs(range, page, pageSize, statusCode, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      const body = await usageRequestLogs({
        page,
        pageSize,
        startDate,
        endDate,
        statusCode,
        session: session || undefined,
      })
      // Null is the IPC's backend-failure signal — a dead backend must read as
      // an error, not as "暂无数据".
      if (!body) throw new Error(t('error.backendUnreachable'))
      return body
    },
  })
}

/** Provider 统计。 */
export function useProviderStats(range: TrendRange, session?: string) {
  return useQuery({
    queryKey: usageKeys.providerStats(range, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      const rows = await usageProviderStats({ startDate, endDate, session: session || undefined })
      if (!rows) throw new Error(t('error.backendUnreachable'))
      return rows
    },
  })
}

/** 模型统计。 */
export function useModelStats(range: TrendRange, session?: string) {
  return useQuery({
    queryKey: usageKeys.modelStats(range, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      const rows = await usageModelStats({ startDate, endDate, session: session || undefined })
      if (!rows) throw new Error(t('error.backendUnreachable'))
      return rows
    },
  })
}

/** Event bridge — the backend announces each written usage row on the bus;
 *  the shared socket invalidates every usage query. No polling. */
export function useUsageEventBridge(): void {
  const queryClient = useQueryClient()
  useEffect(
    () => connectEvents(
      (event) => {
        if (event !== 'usage.recorded') return
        void queryClient.invalidateQueries({ queryKey: usageKeys.all })
      },
      () => undefined,
      undefined,
      { sessionFilter: false },
    ),
    [queryClient],
  )
}
