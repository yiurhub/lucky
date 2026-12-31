/** Usage console methods hosted on the provider-layer RPC surface: the
 *  panels call these through dsh's Typert gateway instead of a REST route. */
import { bus, EVENTS } from '@lucky/events'
import {
  readUsageFoldRows,
  readUsagePage,
  readUsageStatsRows,
  type UsageFoldRec,
  type UsageStatsRec,
} from '@lucky/usage/read.js'

const formatDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const localDate = (ts: number): string => formatDate(new Date(ts))

interface Bucket {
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

function emptyBucket(date: string): Bucket {
  return {
    date,
    messages: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    cacheHitRate: 0,
    cost: 0,
  }
}

interface DayTemplate {
  dates: string[]
  index: Map<number, number>
}

/** Local calendar day encoded as an integer so row folds group by day without
 *  formatting a date string per row. */
const dayKeyOf = (d: Date): number => d.getFullYear() * 512 + d.getMonth() * 32 + d.getDate()

let templateCache: { key: string; template: DayTemplate } | undefined

/** The window's day labels, computed once per fold so every session shares the
 *  same date keys instead of rebuilding them. */
function dayTemplate(days: number): DayTemplate {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const key = `${days}:${todayStart}`
  if (templateCache?.key === key) return templateCache.template
  const dates: string[] = []
  const index = new Map<number, number>()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayStart - i * 86_400_000)
    index.set(dayKeyOf(d), dates.length)
    dates.push(formatDate(d))
  }
  const template = { dates, index }
  templateCache = { key, template }
  return template
}

const num = (v: number | null | undefined): number => (typeof v === 'number' ? v : 0)
const cost = (r: { total_cost_usd: string | null }): number => {
  const n = Number(r.total_cost_usd)
  return Number.isFinite(n) ? n : 0
}

interface Totals {
  messages: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cacheWrite: number
  reasoningTokens: number
  cost: number
}

interface FoldAcc {
  daily: Bucket[]
  heat: Int32Array
  heatOrder: number[]
  totals: Totals
}

function newAcc(tpl: DayTemplate): FoldAcc {
  return {
    daily: tpl.dates.map(date => emptyBucket(date)),
    heat: new Int32Array(7 * 24),
    heatOrder: [],
    totals: {
      messages: 0,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoningTokens: 0,
      cost: 0,
    },
  }
}

interface RowFold {
  dayIdx: number | undefined
  dayNum: number
  hour: number
  cr: number
  cw: number
  out: number
  reasoning: number
  fresh: number
  tok: number
  c: number
}

/** Derive one row's folded values once; a row contributes to both `all` and
 *  its session block without re-parsing the timestamp in each fold. */
function foldRow(r: UsageFoldRec, tpl: DayTemplate): RowFold {
  const t = new Date(r.created_at)
  const cr = num(r.cache_read)
  const cw = num(r.cache_write)
  const inTotal = num(r.input_tokens)
  const out = num(r.output_tokens)
  return {
    dayIdx: tpl.index.get(dayKeyOf(t)),
    dayNum: (t.getDay() + 6) % 7,
    hour: t.getHours(),
    cr,
    cw,
    out,
    reasoning: num(r.reasoning_tokens),
    fresh: Math.max(0, inTotal - cr - cw),
    tok: num(r.total_tokens) || inTotal + out,
    c: cost(r),
  }
}

function applyRow(acc: FoldAcc, f: RowFold): void {
  if (f.dayIdx !== undefined) {
    const b = acc.daily[f.dayIdx]
    b.messages += 1
    b.tokens += f.tok
    b.inputTokens += f.fresh
    b.outputTokens += f.out
    b.cacheRead += f.cr
    b.cacheWrite += f.cw
    b.reasoningTokens += f.reasoning
    b.cost += f.c
  }
  const t = acc.totals
  t.messages += 1
  t.tokens += f.tok
  t.inputTokens += f.fresh
  t.outputTokens += f.out
  t.cacheRead += f.cr
  t.cacheWrite += f.cw
  t.reasoningTokens += f.reasoning
  t.cost += f.c
  const cell = f.dayNum * 24 + f.hour
  if (acc.heat[cell] === 0) acc.heatOrder.push(cell)
  acc.heat[cell] += 1
}

function finishBlock(id: string, acc: FoldAcc): Record<string, unknown> {
  const daily = acc.daily
  for (const b of daily) {
    const denom = b.inputTokens + b.cacheRead + b.cacheWrite
    b.cacheHitRate = denom > 0 ? b.cacheRead / denom : 0
  }
  const totals = acc.totals
  return {
    id,
    daily,
    heatmap: acc.heatOrder.map(cell => ({
      day: Math.floor(cell / 24),
      hour: cell % 24,
      count: acc.heat[cell],
    })),
    totalMessages: totals.messages,
    totalTokens: totals.tokens,
    totalInputTokens: totals.inputTokens,
    totalOutputTokens: totals.outputTokens,
    totalCacheRead: totals.cacheRead,
    totalCacheWrite: totals.cacheWrite,
    totalReasoningTokens: totals.reasoningTokens,
    totalCost: totals.cost,
  }
}

function foldBlock(id: string, rows: UsageFoldRec[], days: number): Record<string, unknown> {
  const tpl = dayTemplate(days)
  const acc = newAcc(tpl)
  for (const r of rows) applyRow(acc, foldRow(r, tpl))
  return finishBlock(id, acc)
}

function foldAggregate(rows: UsageFoldRec[], days: number): {
  all: Record<string, unknown>
  bySession: Record<string, unknown>[]
} {
  const tpl = dayTemplate(days)
  const all = newAcc(tpl)
  const threads = new Map<string, FoldAcc>()
  for (const r of rows) {
    const f = foldRow(r, tpl)
    applyRow(all, f)
    let acc = threads.get(r.thread_id)
    if (acc === undefined) {
      acc = newAcc(tpl)
      threads.set(r.thread_id, acc)
    }
    applyRow(acc, f)
  }
  return {
    all: finishBlock('__all__', all),
    bySession: [...threads.entries()].map(([id, acc]) => finishBlock(id, acc)),
  }
}

function windowStart(days: number): number {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return todayStart - (days - 1) * 86_400_000
}

/** Folded aggregate cache keyed by the row set returned from the read layer:
 *  the read cache hands back the same array until its data stamp changes, so
 *  a new array is the invalidation signal. */
const aggregateCache = new WeakMap<UsageFoldRec[], Map<string, Record<string, unknown>>>()
const sessionCache = new WeakMap<UsageFoldRec[], Map<string, Record<string, unknown>>>()

function aggregate(input: Record<string, unknown>): Record<string, unknown> {
  const rawDays = Number(input.days)
  if (!Number.isFinite(rawDays) || rawDays < 1) {
    throw new Error('Query parameter `days` is required (positive integer).')
  }
  const d = Math.floor(rawDays)
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  const rows = readUsageFoldRows({
    from: windowStart(d),
    to: Date.now(),
    ...(sessionFilter ? { thread: sessionFilter } : {}),
  })
  const key = `${d}|${sessionFilter ?? ''}`
  let cache = aggregateCache.get(rows)
  if (cache === undefined) {
    cache = new Map()
    aggregateCache.set(rows, cache)
  }
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const folded = foldAggregate(rows, d)
  const result = {
    available: true,
    days: d,
    rangeStart: localDate(windowStart(d)),
    rangeEnd: localDate(Date.now()),
    all: folded.all,
    bySession: folded.bySession,
  }
  cache.set(key, result)
  return result
}

function session(input: Record<string, unknown>): Record<string, unknown> {
  const id = typeof input.id === 'string' ? input.id : ''
  const rawDays = Number(input.days)
  const d = Number.isFinite(rawDays) && rawDays >= 1 ? Math.floor(rawDays) : 30
  const rows = readUsageFoldRows({ from: windowStart(d), to: Date.now(), thread: id })
  let cache = sessionCache.get(rows)
  if (cache === undefined) {
    cache = new Map()
    sessionCache.set(rows, cache)
  }
  const key = `${id}|${d}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const result = { available: true, ...foldBlock(id, rows, d) }
  cache.set(key, result)
  return result
}

function requestLogs(input: Record<string, unknown>): Record<string, unknown> {
  const page = Math.max(0, Math.floor(Number(input.page ?? 0) || 0))
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(input.pageSize ?? 20) || 20)))
  const startDate = Number(input.startDate)
  const endDate = Number(input.endDate)
  const statusCode = Number(input.statusCode)
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  const { rows, total } = readUsagePage(
    {
      from: Number.isFinite(startDate) ? startDate : windowStart(30),
      to: Number.isFinite(endDate) ? endDate : Date.now(),
      ...(sessionFilter ? { thread: sessionFilter } : {}),
      ...(Number.isFinite(statusCode) ? { statusCode: Math.floor(statusCode) } : {}),
    },
    page,
    pageSize,
  )
  return {
    available: true,
    data: rows.map(r => ({
      requestId: r.message_id,
      createdAt: r.created_at,
      provider: r.provider ?? '',
      model: r.model ?? '',
      inputTokens: Math.max(0, num(r.input_tokens) - num(r.cache_read) - num(r.cache_write)),
      outputTokens: num(r.output_tokens),
      cacheRead: num(r.cache_read),
      cacheWrite: num(r.cache_write),
      totalCostUsd: r.total_cost_usd,
      latencyMs: r.latency_ms,
      statusCode: r.status_code ?? 0,
      sessionId: r.thread_id,
    })),
    total,
    page,
    pageSize,
  }
}

function statsWindow(input: Record<string, unknown>): { from: number; to: number } {
  const startDate = Number(input.startDate)
  const endDate = Number(input.endDate)
  return {
    from: Number.isFinite(startDate) ? startDate : windowStart(30),
    to: Number.isFinite(endDate) ? endDate : Date.now(),
  }
}

function statsRows(input: Record<string, unknown>): UsageStatsRec[] {
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  return readUsageStatsRows({ ...statsWindow(input), ...(sessionFilter ? { thread: sessionFilter } : {}) })
}

function trendRows(input: Record<string, unknown>): UsageFoldRec[] {
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  return readUsageFoldRows({ ...statsWindow(input), ...(sessionFilter ? { thread: sessionFilter } : {}) })
}

interface GroupStat {
  key: string
  requests: number
  tokens: number
  cost: number
  ok: number
  latencySum: number
  latencyN: number
}

function groupStats(rows: UsageStatsRec[], keyOf: (r: UsageStatsRec) => string): GroupStat[] {
  const groups = new Map<string, GroupStat>()
  for (const r of rows) {
    const key = keyOf(r)
    if (!key) continue
    const g = groups.get(key) ?? { key, requests: 0, tokens: 0, cost: 0, ok: 0, latencySum: 0, latencyN: 0 }
    g.requests += 1
    g.tokens += num(r.total_tokens) || num(r.input_tokens) + num(r.output_tokens)
    g.cost += cost(r)
    if ((r.status_code ?? 0) >= 200 && (r.status_code ?? 0) < 300) g.ok += 1
    if (typeof r.latency_ms === 'number') {
      g.latencySum += r.latency_ms
      g.latencyN += 1
    }
    groups.set(key, g)
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens)
}

const providerStatsCache = new WeakMap<UsageStatsRec[], Record<string, unknown>[]>()
const modelStatsCache = new WeakMap<UsageStatsRec[], Record<string, unknown>[]>()

function providerStats(input: Record<string, unknown>): Record<string, unknown>[] {
  const rows = statsRows(input)
  const hit = providerStatsCache.get(rows)
  if (hit !== undefined) return hit
  const result = groupStats(rows, r => r.provider ?? '').map(s => ({
    provider: s.key,
    requests: s.requests,
    tokens: s.tokens,
    cost: s.cost.toFixed(6),
    successRate: s.requests > 0 ? (s.ok / s.requests) * 100 : 0,
    avgLatencyMs: s.latencyN > 0 ? Math.round(s.latencySum / s.latencyN) : 0,
  }))
  providerStatsCache.set(rows, result)
  return result
}

function modelStats(input: Record<string, unknown>): Record<string, unknown>[] {
  const rows = statsRows(input)
  const hit = modelStatsCache.get(rows)
  if (hit !== undefined) return hit
  const result = groupStats(rows, r => r.model ?? '').map(s => ({
    model: s.key,
    requests: s.requests,
    tokens: s.tokens,
    cost: s.cost.toFixed(6),
    avgCostPerRequest: (s.cost / Math.max(1, s.requests)).toFixed(6),
  }))
  modelStatsCache.set(rows, result)
  return result
}

const MAX_FILL_DAYS = 366

function fillDailyRange(
  series: Array<{ date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }>,
  from: number,
  to: number,
): Array<{ date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }> {
  const byDate = new Map(series.map(p => [p.date, p]))
  const cursor = new Date(from)
  cursor.setHours(0, 0, 0, 0)
  const out: typeof series = []
  while (cursor.getTime() <= to) {
    if (out.length > MAX_FILL_DAYS) return series
    const date = localDate(cursor.getTime())
    out.push(byDate.get(date) ?? { date, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })
    cursor.setDate(cursor.getDate() + 1)
  }
  return out
}

const trendsCache = new WeakMap<UsageFoldRec[], Map<string, unknown[]>>()

function trends(input: Record<string, unknown>): unknown[] {
  const { from, to } = statsWindow(input)
  const rows = trendRows(input)
  if (rows.length === 0) return []
  const key = `${dayKeyOf(new Date(from))}|${dayKeyOf(new Date(to))}`
  let cache = trendsCache.get(rows)
  if (cache === undefined) {
    cache = new Map()
    trendsCache.set(rows, cache)
  }
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const byDate = new Map<number, { date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }>()
  for (const r of rows) {
    const d = new Date(r.created_at)
    const dayKey = dayKeyOf(d)
    const p = byDate.get(dayKey) ?? { date: formatDate(d), input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }
    p.input += Math.max(0, num(r.input_tokens) - num(r.cache_read) - num(r.cache_write))
    p.output += num(r.output_tokens)
    p.cacheRead += num(r.cache_read)
    p.cacheWrite += num(r.cache_write)
    p.cost += cost(r)
    byDate.set(dayKey, p)
  }
  const result = fillDailyRange(
    [...byDate.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p),
    from,
    to,
  )
  cache.set(key, result)
  return result
}

export const usageMethods = {
  aggregate,
  session,
  requestLogs,
  providerStats,
  modelStats,
  trends,
}

/** Default dashboard windows: 7d/30d range tabs and the 168d heatmap. */
const PREWARM_DAYS = [7, 30, 168]
const PREWARM_TREND_DAYS = [7, 30]
const PREWARM_DEBOUNCE_MS = 150
let prewarmTimer: ReturnType<typeof setTimeout> | undefined
let prewarmWired = false

function warmUsage(): void {
  const to = Date.now()
  for (const days of PREWARM_DAYS) {
    try {
      aggregate({ days })
    } catch {
      /* best-effort warm-up */
    }
  }
  for (const days of PREWARM_TREND_DAYS) {
    const from = windowStart(days)
    for (const run of [
      () => trends({ startDate: from, endDate: to }),
      () => requestLogs({ page: 0, pageSize: 20, startDate: from, endDate: to }),
      () => providerStats({ startDate: from, endDate: to }),
      () => modelStats({ startDate: from, endDate: to }),
    ]) {
      try {
        run()
      } catch {
        /* best-effort warm-up */
      }
    }
  }
}

function scheduleUsagePrewarm(): void {
  if (prewarmTimer !== undefined) return
  prewarmTimer = setTimeout(() => {
    prewarmTimer = undefined
    warmUsage()
  }, PREWARM_DEBOUNCE_MS)
  prewarmTimer.unref()
}

/** Warm the dashboard's default windows, then refresh them after each written
 *  usage row so the first open hits memory instead of SQLite. */
export function prewarmUsage(): void {
  if (!prewarmWired) {
    prewarmWired = true
    bus.on(EVENTS.USAGE_RECORDED, scheduleUsagePrewarm)
  }
  warmUsage()
}
