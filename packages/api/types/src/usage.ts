/** The usage wire shapes — what the backend's usage routes answer with and
 *  what the console's dashboards read. Declared once here: the same interface
 *  is the server's return type and the client's parse target. */
export interface Block {
  id: string
  daily: Bucket[]
  heatmap: { day: number; hour: number; count: number }[]
  totalMessages: number
  totalTokens: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheRead: number
  totalCacheWrite: number
  totalReasoningTokens: number
  totalCost: number
}

/** One day of the trend series. */
export interface TrendPoint {
  date: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

/** One call in the request log. */
export interface RequestLogRow {
  requestId: string
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cacheWrite: number
  totalCostUsd: string | null
  latencyMs: number | null
  statusCode: number
  createdAt: number
  /** The session the call was made in — the log's own 来源 (its thread id). */
  sessionId: string
}

export interface RequestLogsBody {
  available: boolean
  data: RequestLogRow[]
  total: number
  page: number
  pageSize: number
}

/** One local day of the aggregate. Exported — the wire shape the console's
 *  usage panel reads, so it is declared once here rather than restated. */
export interface Bucket {
  date: string
  messages: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cacheWrite: number
  reasoningTokens: number
  cacheHitRate: number
  cost: number
}

export interface ModelStatRow {
  model: string
  requests: number
  tokens: number
  cost: string
  avgCostPerRequest: string
}

export interface AggregateBody {
  available: boolean
  days: number
  rangeStart: string
  rangeEnd: string
  all: Block
  bySession: Block[]
}

export interface ProviderStatRow {
  provider: string
  requests: number
  tokens: number
  cost: string
  successRate: number
  avgLatencyMs: number
}

/** The wire shape both the script and the native paths answer with. */
export interface UsageResult {
  success: boolean
  data?: UsageData[]
  error?: string
}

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
