// Usage — aggregate per-day / per-session token usage over the global usage
// store (`~/.lucky/usage.db`, one row per LLM call written by the dsh
// firehose tap). All read handlers are mtime-cached off the db file and
// serialised once per miss (the dashboard polls every 30s).

import { Hono } from 'hono';
import { cachedJsonString } from '@lucky/services-bootstrap/cache.js';
import { usageDbFile } from '@lucky/services-usage/store.js';
import { readUsagePage, readUsageRows, type UsageRec } from '@lucky/services-usage/read.js';

const app = new Hono();

/** One local day of the aggregate. Exported — the wire shape the console's
 *  usage panel reads, so it is declared once here rather than restated. */
export interface Bucket {
  date: string;
  messages: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  reasoningTokens: number;
  cacheHitRate: number;
  cost: number;
}

export interface Block {
  id: string;
  daily: Bucket[];
  heatmap: { day: number; hour: number; count: number }[];
  totalMessages: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalReasoningTokens: number;
  totalCost: number;
}

export interface AggregateBody {
  available: boolean;
  days: number;
  rangeStart: string;
  rangeEnd: string;
  all: Block;
  bySession: Block[];
}

/** One call in the request log. */
export interface RequestLogRow {
  requestId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalCostUsd: string | null;
  latencyMs: number | null;
  statusCode: number;
  createdAt: number;
  dataSource: string;
}

export interface RequestLogsBody {
  available: boolean;
  data: RequestLogRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ProviderStatRow {
  provider: string;
  requests: number;
  tokens: number;
  cost: string;
  successRate: number;
  avgLatencyMs: number;
}

export interface ModelStatRow {
  model: string;
  requests: number;
  tokens: number;
  cost: string;
  avgCostPerRequest: string;
}

const localDate = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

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
  };
}

/** Day buckets covering the trailing `days` local days, oldest first. */
function buildDailyBuckets(days: number): Bucket[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const out: Bucket[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(emptyBucket(localDate(todayStart - i * 86_400_000)));
  return out;
}

const num = (v: number | null | undefined): number => (typeof v === 'number' ? v : 0);
const cost = (r: UsageRec): number => {
  const n = Number(r.total_cost_usd);
  return Number.isFinite(n) ? n : 0;
};

/** Fold rows into one usage block. `input_tokens` is stored TOTAL
 *  (semantics=1) — the wire's per-bucket split re-derives fresh input and the
 *  hit rate from the cache fields. */
function foldBlock(id: string, rows: UsageRec[], days: number): Block {
  const daily = buildDailyBuckets(days);
  const byDate = new Map(daily.map((b) => [b.date, b]));
  const heat = new Map<string, { day: number; hour: number; count: number }>();
  const totals = {
    messages: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    cost: 0,
  };
  for (const r of rows) {
    const b = byDate.get(localDate(r.created_at));
    const cr = num(r.cache_read);
    const cw = num(r.cache_write);
    const inTotal = num(r.input_tokens);
    const fresh = Math.max(0, inTotal - cr - cw);
    const tok = num(r.total_tokens) || inTotal + num(r.output_tokens);
    const c = cost(r);
    if (b) {
      b.messages += 1;
      b.tokens += tok;
      b.inputTokens += fresh;
      b.outputTokens += num(r.output_tokens);
      b.cacheRead += cr;
      b.cacheWrite += cw;
      b.reasoningTokens += num(r.reasoning_tokens);
      b.cost += c;
    }
    totals.messages += 1;
    totals.tokens += tok;
    totals.inputTokens += fresh;
    totals.outputTokens += num(r.output_tokens);
    totals.cacheRead += cr;
    totals.cacheWrite += cw;
    totals.reasoningTokens += num(r.reasoning_tokens);
    totals.cost += c;
    const t = new Date(r.created_at);
    const key = `${(t.getDay() + 6) % 7}:${t.getHours()}`;
    const cell = heat.get(key) ?? { day: (t.getDay() + 6) % 7, hour: t.getHours(), count: 0 };
    cell.count += 1;
    heat.set(key, cell);
  }
  for (const b of daily) {
    const denom = b.inputTokens + b.cacheRead + b.cacheWrite;
    b.cacheHitRate = denom > 0 ? b.cacheRead / denom : 0;
  }
  return {
    id,
    daily,
    heatmap: [...heat.values()],
    totalMessages: totals.messages,
    totalTokens: totals.tokens,
    totalInputTokens: totals.inputTokens,
    totalOutputTokens: totals.outputTokens,
    totalCacheRead: totals.cacheRead,
    totalCacheWrite: totals.cacheWrite,
    totalReasoningTokens: totals.reasoningTokens,
    totalCost: totals.cost,
  };
}

/** Window start (local midnight, `days` back) — matches the bucket grid. */
function windowStart(days: number): number {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return todayStart - (days - 1) * 86_400_000;
}

app.get('/aggregate', async (c) => {
  const raw = c.req.query('days');
  const days = Number(raw);
  if (!raw || !Number.isFinite(days) || days < 1) {
    return c.json({ error: 'Query parameter `days` is required (positive integer).' }, 400);
  }
  const d = Math.floor(days);
  const sessionFilter = c.req.query('session');
  const body = await cachedJsonString(
    `usage:aggregate:${d}:${sessionFilter ?? ''}`,
    [usageDbFile()],
    (): AggregateBody => {
      const rows = readUsageRows({
        from: windowStart(d),
        to: Date.now(),
        ...(sessionFilter ? { thread: sessionFilter } : {}),
      });
      const byThread = new Map<string, UsageRec[]>();
      for (const r of rows) {
        const list = byThread.get(r.thread_id) ?? [];
        list.push(r);
        byThread.set(r.thread_id, list);
      }
      return {
        available: true,
        days: d,
        rangeStart: localDate(windowStart(d)),
        rangeEnd: localDate(Date.now()),
        all: foldBlock('__all__', rows, d),
        bySession: [...byThread.entries()].map(([id, list]) => foldBlock(id, list, d)),
      };
    }
  );
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/session/:id', async (c) => {
  const id = c.req.param('id');
  const raw = c.req.query('days');
  const d = raw && Number.isFinite(Number(raw)) && Number(raw) >= 1 ? Math.floor(Number(raw)) : 30;
  const body = await cachedJsonString(`usage:session:${id}:${d}`, [usageDbFile()], () => {
    const rows = readUsageRows({ from: windowStart(d), to: Date.now(), thread: id });
    return { available: true, ...foldBlock(id, rows, d) };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/request-logs', async (c) => {
  const page = Math.max(0, Math.floor(Number(c.req.query('page') ?? 0) || 0));
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(c.req.query('pageSize') ?? 20) || 20)));
  const startDate = Number(c.req.query('startDate'));
  const endDate = Number(c.req.query('endDate'));
  const statusCode = Number(c.req.query('statusCode'));
  const session = c.req.query('session');
  const { rows, total } = readUsagePage(
    {
      from: Number.isFinite(startDate) ? startDate : windowStart(30),
      to: Number.isFinite(endDate) ? endDate : Date.now(),
      ...(session ? { thread: session } : {}),
      ...(Number.isFinite(statusCode) ? { statusCode: Math.floor(statusCode) } : {}),
    },
    page,
    pageSize
  );
  const body: RequestLogsBody = {
    available: true,
    data: rows.map((r): RequestLogRow => ({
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
      dataSource: r.task ?? 'main',
    })),
    total,
    page,
    pageSize,
  };
  return c.json(body);
});

app.get('/provider-stats', async (c) => {
  const body = await cachedJsonString(`usage:pstats:${statsKey(c)}`, [usageDbFile()], () =>
    groupStats(c, (r) => r.provider ?? '').map((s): ProviderStatRow => ({
      provider: s.key,
      requests: s.requests,
      tokens: s.tokens,
      cost: s.cost.toFixed(6),
      successRate: s.requests > 0 ? (s.ok / s.requests) * 100 : 0,
      avgLatencyMs: s.latencyN > 0 ? Math.round(s.latencySum / s.latencyN) : 0,
    }))
  );
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/model-stats', async (c) => {
  const body = await cachedJsonString(`usage:mstats:${statsKey(c)}`, [usageDbFile()], () =>
    groupStats(c, (r) => r.model ?? '').map((s): ModelStatRow => ({
      model: s.key,
      requests: s.requests,
      tokens: s.tokens,
      cost: s.cost.toFixed(6),
      avgCostPerRequest: (s.cost / Math.max(1, s.requests)).toFixed(6),
    }))
  );
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/trends', async (c) => {
  const body = await cachedJsonString(`usage:trends:${statsKey(c)}`, [usageDbFile()], () => {
    const { from, to } = statsWindow(c);
    const rows = statsRows(c);
    // No call inside the window at all → keep the series empty (the chart reads
    // that as 无数据). A window with any call is filled across the whole range:
    // its blank days are true zero-usage days, not missing data.
    if (rows.length === 0) return [];
    const byDate = new Map<string, TrendPoint>();
    for (const r of rows) {
      const date = localDate(r.created_at);
      const p = byDate.get(date) ?? { date, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      p.input += Math.max(0, num(r.input_tokens) - num(r.cache_read) - num(r.cache_write));
      p.output += num(r.output_tokens);
      p.cacheRead += num(r.cache_read);
      p.cacheWrite += num(r.cache_write);
      p.cost += cost(r);
      byDate.set(date, p);
    }
    return fillDailyRange(
      [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
      from,
      to
    );
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

/** Stats window (startDate/endDate queries, default trailing 30 days). */
function statsWindow(c: { req: { query: (k: string) => string | undefined } }): { from: number; to: number } {
  const startDate = Number(c.req.query('startDate'));
  const endDate = Number(c.req.query('endDate'));
  return {
    from: Number.isFinite(startDate) ? startDate : windowStart(30),
    to: Number.isFinite(endDate) ? endDate : Date.now(),
  };
}

/** Filter rows for the stats endpoints (startDate/endDate/session queries). */
function statsRows(c: { req: { query: (k: string) => string | undefined } }): UsageRec[] {
  const session = c.req.query('session');
  return readUsageRows({ ...statsWindow(c), ...(session ? { thread: session } : {}) });
}

/** One day of the trend series. */
export interface TrendPoint {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

const MAX_FILL_DAYS = 366;

/** Zero-fill the [from, to] local-day grid so the trend axis is a calendar,
 *  not the set of active days — one active day in the range then reads as a
 *  spike against a zero baseline instead of a lone dot. Ranges beyond a year
 *  and windows holding no rows stay sparse (no emptiness is invented). */
function fillDailyRange(series: TrendPoint[], from: number, to: number): TrendPoint[] {
  const byDate = new Map(series.map((p) => [p.date, p]));
  const cursor = new Date(from);
  cursor.setHours(0, 0, 0, 0);
  const out: TrendPoint[] = [];
  while (cursor.getTime() <= to) {
    if (out.length > MAX_FILL_DAYS) return series;
    const date = localDate(cursor.getTime());
    out.push(byDate.get(date) ?? { date, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

interface GroupStat {
  key: string;
  requests: number;
  tokens: number;
  cost: number;
  ok: number;
  latencySum: number;
  latencyN: number;
}

function groupStats(
  c: { req: { query: (k: string) => string | undefined } },
  keyOf: (r: UsageRec) => string
): GroupStat[] {
  const groups = new Map<string, GroupStat>();
  for (const r of statsRows(c)) {
    const key = keyOf(r);
    if (!key) continue;
    const g = groups.get(key) ?? { key, requests: 0, tokens: 0, cost: 0, ok: 0, latencySum: 0, latencyN: 0 };
    g.requests += 1;
    g.tokens += num(r.total_tokens) || num(r.input_tokens) + num(r.output_tokens);
    g.cost += cost(r);
    if ((r.status_code ?? 0) >= 200 && (r.status_code ?? 0) < 300) g.ok += 1;
    if (typeof r.latency_ms === 'number') {
      g.latencySum += r.latency_ms;
      g.latencyN += 1;
    }
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens);
}

/** Cache-key fragment carrying the stats window/filter queries. */
function statsKey(c: { req: { query: (k: string) => string | undefined } }): string {
  return `${c.req.query('startDate') ?? ''}:${c.req.query('endDate') ?? ''}:${c.req.query('session') ?? ''}`;
}

export default app;
