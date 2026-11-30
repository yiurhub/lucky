// react-query data layer for the usage panel — cc-switch parity: query keys
// carry the range/filters/page so the cache is precise, every hook defaults to
// a 30s refetch, and the WS event bridge invalidates on new usage rows.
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
import { eventsSocketUrl } from '@lucky/client-runtime/apis/events.js'

const DEFAULT_REFETCH_INTERVAL_MS = 30000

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
      if (!r) throw new Error('后端不可达')
      return r
    },
    refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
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
      if (!rows) throw new Error('后端不可达')
      return rows
    },
    refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  })
}

/** 请求日志（分页）。 */
export function useRequestLogs(range: TrendRange, page: number, pageSize = 20, statusCode?: number, session?: string) {
  return useQuery({
    queryKey: usageKeys.requestLogs(range, page, pageSize, statusCode, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      return (
        (await usageRequestLogs({
          page,
          pageSize,
          startDate,
          endDate,
          statusCode,
          session: session || undefined,
        })) ?? { data: [], total: 0, page: 0, pageSize }
      )
    },
    refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  })
}

/** Provider 统计。 */
export function useProviderStats(range: TrendRange, session?: string) {
  return useQuery({
    queryKey: usageKeys.providerStats(range, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      return (await usageProviderStats({ startDate, endDate, session: session || undefined })) ?? []
    },
    refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  })
}

/** 模型统计。 */
export function useModelStats(range: TrendRange, session?: string) {
  return useQuery({
    queryKey: usageKeys.modelStats(range, session),
    queryFn: async () => {
      const { startDate, endDate } = resolveTrendRange(range)
      return (await usageModelStats({ startDate, endDate, session: session || undefined })) ?? []
    },
    refetchInterval: DEFAULT_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  })
}

/** WS 事件桥 — 后端写新 usage 行时经 WS 桥推送 `usage:recorded`，这里立刻
 *  invalidate 全部 usage 查询，免等 30s 轮询。连不上（端口变更/未起服）就
 *  静默退化为 refetchInterval 轮询。 */
export function useUsageEventBridge() {
  const queryClient = useQueryClient()
  useEffect(() => {
    let ws: WebSocket | null = null
    let disposed = false
    // The URL comes from the backend's own address — never a spelled-out host,
    // which is wrong the moment the backend is pointed elsewhere.
    void eventsSocketUrl()
      .then((url) => {
        if (disposed) return
        try {
          ws = new WebSocket(url)
        } catch {
          return /* WS unavailable — polling fallback */
        }
        ws.onmessage = (e) => {
          try {
            const msg = JSON.parse(e.data as string) as { event?: unknown; payload?: { type?: unknown } }
            // The gateway envelopes bus events as { method:"event", payload:{ type } };
            // accept both that and a bare { event } frame.
            if (msg.event === 'usage:recorded' || msg.payload?.type === 'usage.recorded') {
              void queryClient.invalidateQueries({ queryKey: usageKeys.all })
            }
          } catch {
            /* malformed frame — ignore */
          }
        }
        ws.onerror = () => {
          /* polling fallback */
        }
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      try {
        ws?.close()
      } catch {
        /* noop */
      }
    }
  }, [queryClient])
}
