// Usage read/aggregate equivalence: the optimized projections, SQLite index,
// cache stamps and prewarm must produce byte-identical results to the original
// row-fold implementation across synthetic fixtures.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { UsageRec } from '@lucky/usage/read.js'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-usage-spec-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome

const { writeUsageRow, usageDbFile } = await import('@lucky/usage/store.js')
const { readUsageRows } = await import('@lucky/usage/read.js')
const { usageMethods, prewarmUsage } = await import('@lucky/api-server/rpc/usage.js')

const dayMs = 86_400_000
const FIXED_NOW = new Date(2026, 5, 15, 12, 0, 0).getTime()

const withFixedNow = <T>(fn: () => T, now = FIXED_NOW): T => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  try {
    return fn()
  } finally {
    vi.useRealTimers()
  }
}

// ── Fixture ────────────────────────────────────────────────────────────────

const sessions = 8
const rowCount = 240
const costStrings = ['0.123456', '0.000001', '1.500000', '-0.250000', 'NaN', 'Infinity', '', 'abc', null]
for (let i = 0; i < rowCount; i++) {
  // Includes repeated timestamps (ties) and local day/hour boundaries; every
  // row sits at or before FIXED_NOW so live and bounded windows agree.
  const hour = i % 24
  const dayOffset = (i * 7) % 46
  const tie = i % 20 === 5 || i % 20 === 6
  const createdAt = tie
    ? FIXED_NOW - 5 * dayMs - 3_600_000
    : FIXED_NOW - dayOffset * dayMs - hour * 3_600_000 - (i % 3 === 0 ? 0 : 17)
  writeUsageRow(`s-${i % sessions}`, {
    messageId: `eq-${i}`,
    createdAt,
    totalTokens: i % 9 === 0 ? null : i % 11 === 0 ? 0 : 500 + (i % 700),
    inputTokens: i % 13 === 0 ? null : 300 + (i % 400),
    outputTokens: i % 17 === 0 ? null : 50 + (i % 150),
    cacheRead: i % 5 === 0 ? null : 100 + (i * 3) % 200,
    cacheWrite: i % 7 === 0 ? null : 20 + (i * 5) % 90,
    reasoningTokens: i % 19 === 0 ? null : i % 60,
    model: i % 23 === 0 ? null : `model-${i % 5}`,
    provider: i % 29 === 0 ? null : `provider-${i % 4}`,
    latencyMs: i % 6 === 0 ? null : 100 + (i * 31) % 900,
    statusCode: i % 17 === 0 ? 429 : i % 31 === 0 ? null : i % 41 === 0 ? 500 : 200,
    inputTokenSemantics: 1,
    inputCostUsd: null,
    outputCostUsd: null,
    cacheReadCostUsd: null,
    cacheWriteCostUsd: null,
    totalCostUsd: costStrings[i % costStrings.length] ?? null,
    task: 'main',
  })
}

// ── Original reference implementation ──────────────────────────────────────

const refFormatDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const refLocalDate = (ts: number): string => refFormatDate(new Date(ts))
const refDayKeyOf = (d: Date): number => d.getFullYear() * 512 + d.getMonth() * 32 + d.getDate()
const refNum = (v: number | null | undefined): number => (typeof v === 'number' ? v : 0)
const refCost = (r: UsageRec): number => {
  const n = Number(r.total_cost_usd)
  return Number.isFinite(n) ? n : 0
}

interface RefBucket {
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

const refEmptyBucket = (date: string): RefBucket => ({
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
})

const refWindowStart = (days: number): number => {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return todayStart - (days - 1) * dayMs
}

function refDayTemplate(days: number): { dates: string[]; index: Map<number, number> } {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dates: string[] = []
  const index = new Map<number, number>()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayStart - i * dayMs)
    index.set(refDayKeyOf(d), dates.length)
    dates.push(refFormatDate(d))
  }
  return { dates, index }
}

function refFoldBlock(id: string, rows: UsageRec[], days: number): Record<string, unknown> {
  const tpl = refDayTemplate(days)
  const daily = tpl.dates.map(date => refEmptyBucket(date))
  const heat = new Int32Array(7 * 24)
  const heatOrder: number[] = []
  const totals = {
    messages: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    cost: 0,
  }
  const apply = (r: UsageRec): void => {
    const t = new Date(r.created_at)
    const dayIdx = tpl.index.get(refDayKeyOf(t))
    const dayNum = (t.getDay() + 6) % 7
    const hour = t.getHours()
    const cr = refNum(r.cache_read)
    const cw = refNum(r.cache_write)
    const inTotal = refNum(r.input_tokens)
    const out = refNum(r.output_tokens)
    const reasoning = refNum(r.reasoning_tokens)
    const fresh = Math.max(0, inTotal - cr - cw)
    const tok = refNum(r.total_tokens) || inTotal + out
    const c = refCost(r)
    if (dayIdx !== undefined) {
      const b = daily[dayIdx]
      if (b === undefined) throw new Error('missing bucket')
      b.messages += 1
      b.tokens += tok
      b.inputTokens += fresh
      b.outputTokens += out
      b.cacheRead += cr
      b.cacheWrite += cw
      b.reasoningTokens += reasoning
      b.cost += c
    }
    totals.messages += 1
    totals.tokens += tok
    totals.inputTokens += fresh
    totals.outputTokens += out
    totals.cacheRead += cr
    totals.cacheWrite += cw
    totals.reasoningTokens += reasoning
    totals.cost += c
    const cell = dayNum * 24 + hour
    if (heat[cell] === 0) heatOrder.push(cell)
    heat[cell] = (heat[cell] ?? 0) + 1
  }
  for (const r of rows) apply(r)
  for (const b of daily) {
    const denom = b.inputTokens + b.cacheRead + b.cacheWrite
    b.cacheHitRate = denom > 0 ? b.cacheRead / denom : 0
  }
  return {
    id,
    daily,
    heatmap: heatOrder.map(cell => ({
      day: Math.floor(cell / 24),
      hour: cell % 24,
      count: heat[cell],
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

function refAggregate(days: number, session?: string): Record<string, unknown> {
  const rows = readUsageRows({ from: refWindowStart(days), to: Date.now(), ...(session ? { thread: session } : {}) })
  const tpl = refDayTemplate(days)
  void tpl
  const byThread = new Map<string, UsageRec[]>()
  for (const r of rows) {
    const list = byThread.get(r.thread_id)
    if (list === undefined) byThread.set(r.thread_id, [r])
    else list.push(r)
  }
  return {
    available: true,
    days,
    rangeStart: refLocalDate(refWindowStart(days)),
    rangeEnd: refLocalDate(Date.now()),
    all: refFoldBlock('__all__', rows, days),
    bySession: [...byThread.entries()].map(([id, list]) => refFoldBlock(id, list, days)),
  }
}

function refSession(id: string, days: number): Record<string, unknown> {
  const rows = readUsageRows({ from: refWindowStart(days), to: Date.now(), thread: id })
  return { available: true, ...refFoldBlock(id, rows, days) }
}

function refStatsRows(input: Record<string, unknown>): UsageRec[] {
  const startDate = Number(input.startDate)
  const endDate = Number(input.endDate)
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  return readUsageRows({
    from: Number.isFinite(startDate) ? startDate : refWindowStart(30),
    to: Number.isFinite(endDate) ? endDate : Date.now(),
    ...(sessionFilter ? { thread: sessionFilter } : {}),
  })
}

function refGroupStats(rows: UsageRec[], keyOf: (r: UsageRec) => string): Array<{
  key: string
  requests: number
  tokens: number
  cost: number
  ok: number
  latencySum: number
  latencyN: number
}> {
  const groups = new Map<string, {
    key: string
    requests: number
    tokens: number
    cost: number
    ok: number
    latencySum: number
    latencyN: number
  }>()
  for (const r of rows) {
    const key = keyOf(r)
    if (!key) continue
    const g = groups.get(key) ?? { key, requests: 0, tokens: 0, cost: 0, ok: 0, latencySum: 0, latencyN: 0 }
    g.requests += 1
    g.tokens += refNum(r.total_tokens) || refNum(r.input_tokens) + refNum(r.output_tokens)
    g.cost += refCost(r)
    if ((r.status_code ?? 0) >= 200 && (r.status_code ?? 0) < 300) g.ok += 1
    if (typeof r.latency_ms === 'number') {
      g.latencySum += r.latency_ms
      g.latencyN += 1
    }
    groups.set(key, g)
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens)
}

function refProviderStats(input: Record<string, unknown>): Record<string, unknown>[] {
  const rows = refStatsRows(input)
  return refGroupStats(rows, r => r.provider ?? '').map(s => ({
    provider: s.key,
    requests: s.requests,
    tokens: s.tokens,
    cost: s.cost.toFixed(6),
    successRate: s.requests > 0 ? (s.ok / s.requests) * 100 : 0,
    avgLatencyMs: s.latencyN > 0 ? Math.round(s.latencySum / s.latencyN) : 0,
  }))
}

function refModelStats(input: Record<string, unknown>): Record<string, unknown>[] {
  const rows = refStatsRows(input)
  return refGroupStats(rows, r => r.model ?? '').map(s => ({
    model: s.key,
    requests: s.requests,
    tokens: s.tokens,
    cost: s.cost.toFixed(6),
    avgCostPerRequest: (s.cost / Math.max(1, s.requests)).toFixed(6),
  }))
}

function refFillDailyRange(
  series: Array<{ date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }>,
  from: number,
  to: number,
): Array<{ date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }> {
  const byDate = new Map(series.map(p => [p.date, p]))
  const cursor = new Date(from)
  cursor.setHours(0, 0, 0, 0)
  const out: typeof series = []
  while (cursor.getTime() <= to) {
    if (out.length > 366) return series
    const date = refLocalDate(cursor.getTime())
    out.push(byDate.get(date) ?? { date, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })
    cursor.setDate(cursor.getDate() + 1)
  }
  return out
}

function refTrends(input: Record<string, unknown>): unknown[] {
  const startDate = Number(input.startDate)
  const endDate = Number(input.endDate)
  const from = Number.isFinite(startDate) ? startDate : refWindowStart(30)
  const to = Number.isFinite(endDate) ? endDate : Date.now()
  const rows = refStatsRows(input)
  if (rows.length === 0) return []
  const byDate = new Map<number, { date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }>()
  for (const r of rows) {
    const d = new Date(r.created_at)
    const dayKey = refDayKeyOf(d)
    const p = byDate.get(dayKey) ?? { date: refFormatDate(d), input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }
    p.input += Math.max(0, refNum(r.input_tokens) - refNum(r.cache_read) - refNum(r.cache_write))
    p.output += refNum(r.output_tokens)
    p.cacheRead += refNum(r.cache_read)
    p.cacheWrite += refNum(r.cache_write)
    p.cost += refCost(r)
    byDate.set(dayKey, p)
  }
  return refFillDailyRange(
    [...byDate.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p),
    from,
    to,
  )
}

function refRequestLogs(input: Record<string, unknown>): Record<string, unknown> {
  const page = Math.max(0, Math.floor(Number(input.page ?? 0) || 0))
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(input.pageSize ?? 20) || 20)))
  const startDate = Number(input.startDate)
  const endDate = Number(input.endDate)
  const statusCode = Number(input.statusCode)
  const sessionFilter = typeof input.session === 'string' && input.session !== '' ? input.session : undefined
  const from = Number.isFinite(startDate) ? startDate : refWindowStart(30)
  const to = Number.isFinite(endDate) ? endDate : Date.now()
  const rows = readUsageRows({
    from,
    to,
    ...(sessionFilter ? { thread: sessionFilter } : {}),
    ...(Number.isFinite(statusCode) ? { statusCode: Math.floor(statusCode) } : {}),
  }).filter(r => r.created_at <= to)
  const slice = rows.slice(page * pageSize, page * pageSize + pageSize)
  return {
    available: true,
    data: slice.map(r => ({
      requestId: r.message_id,
      createdAt: r.created_at,
      provider: r.provider ?? '',
      model: r.model ?? '',
      inputTokens: Math.max(0, refNum(r.input_tokens) - refNum(r.cache_read) - refNum(r.cache_write)),
      outputTokens: refNum(r.output_tokens),
      cacheRead: refNum(r.cache_read),
      cacheWrite: refNum(r.cache_write),
      totalCostUsd: r.total_cost_usd,
      latencyMs: r.latency_ms,
      statusCode: r.status_code ?? 0,
      sessionId: r.thread_id,
    })),
    total: rows.length,
    page,
    pageSize,
  }
}

const sameJson = (actual: unknown, expected: unknown, label: string): void => {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), label)
}

// ── Tests ──────────────────────────────────────────────────────────────────

afterAll(() => {
  if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousEnv.USERPROFILE
  if (previousEnv.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previousEnv.HOME
  try {
    rmSync(tempHome, { recursive: true, force: true })
  } catch {
    /* open sqlite handles keep the temp home until process exit */
  }
})

void test('aggregate and session match the original fold byte-for-byte', () => {
  withFixedNow(() => {
    for (const days of [1, 7, 14, 30, 60, 168, 400]) {
      sameJson(usageMethods.aggregate({ days }), refAggregate(days), `aggregate days=${days}`)
    }
    for (const session of ['s-0', 's-3', 's-7', 'missing']) {
      sameJson(
        usageMethods.aggregate({ days: 30, session }),
        refAggregate(30, session),
        `aggregate session=${session}`,
      )
    }
    for (const [id, days] of [['s-0', 7], ['s-3', 30], ['missing', 30]] as const) {
      sameJson(usageMethods.session({ id, days }), refSession(id, days), `session ${id}/${days}`)
    }
    assert.throws(() => usageMethods.aggregate({ days: 0 }), /days/)
  })
})

void test('stats, trends and request logs match the original folds', () => {
  withFixedNow(() => {
    const windows = [
      { startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW },
      { startDate: FIXED_NOW - 29 * dayMs, endDate: FIXED_NOW },
      { startDate: FIXED_NOW - 40 * dayMs, endDate: FIXED_NOW - 5 * dayMs },
    ]
    for (const input of windows) {
      sameJson(usageMethods.providerStats(input), refProviderStats(input), `providerStats ${JSON.stringify(input)}`)
      sameJson(usageMethods.modelStats(input), refModelStats(input), `modelStats ${JSON.stringify(input)}`)
      sameJson(usageMethods.trends(input), refTrends(input), `trends ${JSON.stringify(input)}`)
    }
    const sessionInput = { startDate: FIXED_NOW - 29 * dayMs, endDate: FIXED_NOW, session: 's-2' }
    sameJson(usageMethods.providerStats(sessionInput), refProviderStats(sessionInput), 'providerStats session')
    sameJson(usageMethods.modelStats(sessionInput), refModelStats(sessionInput), 'modelStats session')
    sameJson(usageMethods.trends(sessionInput), refTrends(sessionInput), 'trends session')

    const logInputs = [
      { page: 0, pageSize: 7, startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW },
      { page: 1, pageSize: 7, startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW },
      { page: 3, pageSize: 13, startDate: FIXED_NOW - 29 * dayMs, endDate: FIXED_NOW, statusCode: 200 },
      { page: 0, pageSize: 5, startDate: FIXED_NOW - 29 * dayMs, endDate: FIXED_NOW, session: 's-1' },
      { page: 2, pageSize: 9, startDate: FIXED_NOW - 40 * dayMs, endDate: FIXED_NOW - 5 * dayMs },
    ]
    for (const input of logInputs) {
      sameJson(usageMethods.requestLogs(input), refRequestLogs(input), `requestLogs ${JSON.stringify(input)}`)
    }
  })
})

void test('invalidated caches refresh after in-process and external writes', async () => {
  const before = withFixedNow(() => usageMethods.aggregate({ days: 7 }) as { all: { totalMessages: number } })
  writeUsageRow('s-0', {
    messageId: 'eq-fresh-in-process',
    createdAt: FIXED_NOW - 1000,
    totalTokens: 1234,
    inputTokens: 1000,
    outputTokens: 234,
    cacheRead: 100,
    cacheWrite: 50,
    reasoningTokens: 7,
    model: 'model-0',
    provider: 'provider-0',
    latencyMs: 120,
    statusCode: 200,
    inputTokenSemantics: 1,
    inputCostUsd: null,
    outputCostUsd: null,
    cacheReadCostUsd: null,
    cacheWriteCostUsd: null,
    totalCostUsd: '0.010000',
    task: 'main',
  })
  withFixedNow(() => {
    const after = usageMethods.aggregate({ days: 7 }) as { all: { totalMessages: number } }
    assert.equal(after.all.totalMessages, before.all.totalMessages + 1)
    sameJson(usageMethods.aggregate({ days: 7 }), refAggregate(7), 'aggregate after write')
    sameJson(usageMethods.trends({ startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW }), refTrends({ startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW }), 'trends after write')
  })

  // External writer: no generation bump, so the stamp's stat probe must catch it.
  const external = new Database(usageDbFile())
  external.pragma('busy_timeout = 5000')
  external.prepare(`INSERT INTO usage_log (message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens,
    cache_read, cache_write, reasoning_tokens, model, provider, latency_ms, status_code, input_token_semantics,
    input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_write_cost_usd, total_cost_usd, task)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'eq-external-write', 's-1', FIXED_NOW - 2000, 99, 80, 19, 10, 5, 3, 'model-1', 'provider-1', 50, 200, 1,
    null, null, null, null, '0.020000', 'main',
  )
  external.close()
  // Advance past the stat-probe throttle so the external write is observed.
  withFixedNow(() => {
    const after = usageMethods.aggregate({ days: 7 }) as { all: { totalMessages: number } }
    assert.equal(after.all.totalMessages, before.all.totalMessages + 2)
    sameJson(usageMethods.aggregate({ days: 7 }), refAggregate(7), 'aggregate after external write')
    sameJson(usageMethods.requestLogs({ page: 0, pageSize: 10, startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW }), refRequestLogs({ page: 0, pageSize: 10, startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW }), 'requestLogs after external write')
  }, FIXED_NOW + 1000)
})

void test('prewarm fills the default dashboard windows and refreshes after a write', async () => {
  withFixedNow(() => { prewarmUsage() })
  withFixedNow(() => {
    for (const days of [7, 30, 168]) {
      sameJson(usageMethods.aggregate({ days }), refAggregate(days), `prewarmed aggregate days=${days}`)
    }
    const input = { startDate: FIXED_NOW - 6 * dayMs, endDate: FIXED_NOW }
    sameJson(usageMethods.providerStats(input), refProviderStats(input), 'prewarmed providerStats')
    sameJson(usageMethods.modelStats(input), refModelStats(input), 'prewarmed modelStats')
    sameJson(usageMethods.trends(input), refTrends(input), 'prewarmed trends')
    sameJson(usageMethods.requestLogs({ page: 0, pageSize: 20, ...input }), refRequestLogs({ page: 0, pageSize: 20, ...input }), 'prewarmed requestLogs')
  })
  writeUsageRow('s-2', {
    messageId: 'eq-prewarm-refresh',
    createdAt: FIXED_NOW - 500,
    totalTokens: 10,
    inputTokens: 8,
    outputTokens: 2,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    model: 'model-2',
    provider: 'provider-2',
    latencyMs: 5,
    statusCode: 200,
    inputTokenSemantics: 1,
    inputCostUsd: null,
    outputCostUsd: null,
    cacheReadCostUsd: null,
    cacheWriteCostUsd: null,
    totalCostUsd: '0.000100',
    task: 'main',
  })
  await new Promise(resolve => setTimeout(resolve, 300))
  withFixedNow(() => {
    sameJson(usageMethods.aggregate({ days: 7 }), refAggregate(7), 'aggregate after scheduled prewarm refresh')
  })
})

void test('a missing usage db reads as zero rows', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'lucky-usage-empty-'))
  process.env.USERPROFILE = emptyHome
  process.env.HOME = emptyHome
  try {
    const result = usageMethods.aggregate({ days: 7 }) as { available: boolean; all: { totalMessages: number }; bySession: unknown[] }
    assert.equal(result.available, true)
    assert.equal(result.all.totalMessages, 0)
    assert.deepEqual(result.bySession, [])
    assert.deepEqual(usageMethods.requestLogs({ page: 0, pageSize: 20 }), { available: true, data: [], total: 0, page: 0, pageSize: 20 })
  } finally {
    process.env.USERPROFILE = tempHome
    process.env.HOME = tempHome
    try {
      rmSync(emptyHome, { recursive: true, force: true })
    } catch {
      /* disposable */
    }
  }
})
