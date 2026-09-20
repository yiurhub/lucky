// Usage API — the aggregate time-series, request log, and per-provider /
// per-model breakdowns over /api/v1/usage. Buckets are computed on the backend
// so the panels only draw.
import type { AggregateBody, ModelStatRow, ProviderStatRow, RequestLogsBody, TrendPoint } from '@lucky/api-types'
import { restGet } from './rest'

/** Query string from non-empty values only. */
function qs(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v))
  const s = q.toString()
  return s === '' ? '' : `?${s}`
}

export function usageAggregate(body?: { days?: number; session?: string }): Promise<AggregateBody | null> {
  return restGet(`/api/v1/usage/aggregate${qs({ days: body?.days, session: body?.session })}`)
}

export function usageRequestLogs(body?: {
  page?: number
  pageSize?: number
  startDate?: number
  endDate?: number
  statusCode?: number
  session?: string
}): Promise<RequestLogsBody | null> {
  return restGet(
    `/api/v1/usage/request-logs${qs({
      page: body?.page,
      pageSize: body?.pageSize,
      startDate: body?.startDate,
      endDate: body?.endDate,
      statusCode: body?.statusCode,
      session: body?.session,
    })}`,
  )
}

export function usageProviderStats(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<ProviderStatRow[] | null> {
  return restGet(`/api/v1/usage/provider-stats${qs({ ...body })}`)
}

export function usageModelStats(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<ModelStatRow[] | null> {
  return restGet(`/api/v1/usage/model-stats${qs({ ...body })}`)
}

export function usageTrends(body?: {
  startDate?: number
  endDate?: number
  session?: string
}): Promise<TrendPoint[] | null> {
  return restGet(`/api/v1/usage/trends${qs({ ...body })}`)
}
