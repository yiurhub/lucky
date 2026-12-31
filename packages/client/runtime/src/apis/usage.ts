// Usage API — the aggregate time-series, request log, and per-provider /
// per-model breakdowns straight over dsh's Remote gateway (the `usage` RPC namespace).
import type { AggregateBody, ModelStatRow, ProviderStatRow, RequestLogsBody, TrendPoint } from '@lucky/api-types'
import { invokeOrNull } from '@lucky/client-runtime/remote/index.js'

export function usageAggregate(body?: { days?: number; session?: string }): Promise<AggregateBody | null> {
  return invokeOrNull<AggregateBody>('usage.aggregate', { days: body?.days, session: body?.session })
}

export function usageRequestLogs(body?: {
  page?: number
  pageSize?: number
  startDate?: number
  endDate?: number
  statusCode?: number
  session?: string
}): Promise<RequestLogsBody | null> {
  return invokeOrNull<RequestLogsBody>('usage.requestLogs', { ...body })
}

export function usageProviderStats(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<ProviderStatRow[] | null> {
  return invokeOrNull<ProviderStatRow[]>('usage.providerStats', { ...body })
}

export function usageModelStats(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<ModelStatRow[] | null> {
  return invokeOrNull<ModelStatRow[]>('usage.modelStats', { ...body })
}

export function usageTrends(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<TrendPoint[] | null> {
  return invokeOrNull<TrendPoint[]>('usage.trends', { ...body })
}
