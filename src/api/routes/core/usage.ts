// Usage — aggregate per-day / per-session token usage.
//
// Source of truth: the global usage store (`~/.lucky/usage.db`, written per
// LLM call by `finalizeCallModel`). Rows carry the provider-reported token
// counts, the wall-clock call time and the model, so the per-day aggregator
// folds them directly — no checkpoint walking. Because usage lives outside
// the per-session checkpoints, clearing or deleting a session never erases
// its usage; orphan threads (deleted sessions) still show up in bySession.

import { join } from 'path';
import { Hono } from 'hono';
import { listSessions, getSession } from '@/services/session/sessions.js';
import { getLuckyDir } from '@/config/index.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';
import { loadAllUsageRows, loadUsageRows, usageDbFile, type UsageRow } from '@/agents/checkpoint/index.js';
import { computeCallCost } from '@/services/usage/cost.js';
import { cachedJsonString } from '@/services/bootstrap/cache.js';
import logger from '@/utils/logger.js';

const log = logger('usage-route');

const app = new Hono();

interface DailyBucket {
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
interface HeatmapCell {
  day: number;
  hour: number;
  count: number;
}
interface ModelUsage {
  model: string;
  messages: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  reasoningTokens: number;
  cost: number;
}
interface SessionUsage {
  id: string;
  daily: DailyBucket[];
  heatmap: HeatmapCell[];
  totalMessages: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalReasoningTokens: number;
  totalCost: number;
  byModel: ModelUsage[];
}
interface AggregateUsage {
  days: number;
  rangeStart: string;
  rangeEnd: string;
  all: SessionUsage;
  bySession: SessionUsage[];
}

function buildDailyBuckets(days: number): { date: string; startMs: number; endMs: number }[] {
  const buckets: { date: string; startMs: number; endMs: number }[] = [];
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * 86_400_000;
    const d = new Date(start);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    buckets.push({ date, startMs: start, endMs: start + 86_400_000 });
  }
  return buckets;
}

function emptyHeatmap(): number[][] {
  return Array.from({ length: 7 }, () => Array(24).fill(0));
}

/** Read a model's pricing from the config. The cost fields are per-1M-tokens USD;
 *  cache_creation is the cache-write rate (Anthropic's 1.25× input) and cache_read is
 *  the cache-hit rate (Anthropic's 0.1× input). When a model has no `cost` config
 *  we fall back to 0 — the dashboard just doesn't show a cost. */
function readCostTable(
  modelId?: string
): { input: number; output: number; cacheRead: number; cacheWrite: number } | null {
  try {
    if (!modelId) return null;
    const c = getEffectiveModelConfig(modelId)?.model?.cost as
      | {
          input?: number;
          output?: number;
          cacheRead?: number;
          cacheWrite?: number;
          cache_read?: number;
          cache_write?: number;
        }
      | undefined;
    // Model.cost 类型是 camelCase，但部分来源可能是 snake_case —— 两者都读。
    return c
      ? {
          input: c.input ?? 0,
          output: c.output ?? 0,
          cacheRead: c.cacheRead ?? c.cache_read ?? 0,
          cacheWrite: c.cacheWrite ?? c.cache_write ?? 0,
        }
      : null;
  } catch {
    return null;
  }
}

/** Fold usage_log rows into per-day buckets. Each row is one LLM call — the
 *  same attribution the old checkpoint walk produced, minus the walk.
 *
 *  Per-model costing: each row's model is looked up in the provider catalog;
 *  rows without a model name fall back to the session's default. */
function foldRows(
  rows: UsageRow[],
  buckets: { date: string; startMs: number; endMs: number }[],
  defaultModel?: string
): SessionUsage {
  const daily: DailyBucket[] = buckets.map((b) => ({
    date: b.date,
    messages: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoningTokens: 0,
    cacheHitRate: 0,
    cost: 0,
  }));
  const heat = emptyHeatmap();
  const byModelMap = new Map<string, ModelUsage>();
  // Per-fold cost-table memo: modelId set is tiny but row count can be in
  // the hundreds, so without this readCostTable re-queries the catalog once per
  // row (N calls for a finite model set). Key is "" for rows with none.
  const costCache = new Map<string, ReturnType<typeof readCostTable>>();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  for (const r of rows) {
    const ts = r.createdAt;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    // totalTokens is provider total_tokens (input + output); the token COUNT
    // uses it directly. For COST, decompose: fresh (uncached) input at the
    // input rate, cache_read at the cache-read rate, cache_write at the
    // cache-write rate, output at the output rate.
    const inTok = r.totalTokens ?? 0;
    const outTok = r.outputTokens ?? 0;
    const cacheRead = r.cacheRead ?? 0;
    const cacheWrite = r.cacheWrite ?? 0;
    const reasoningTokens = r.reasoningTokens ?? 0;
    const inputTok = r.inputTokens ?? Math.max(0, inTok - outTok);
    // LangChain 的 usage_metadata.input_tokens 是 TOTAL 语义（input + cache_read
    // + cache_write），所以 输入·未命中(fresh) = input − cacheRead − cacheWrite。
    // 旧公式 input − cacheRead 漏减 cacheWrite —— 高估未命中，且把 cacheWrite 按
    // 输入价重复计费。
    const fresh = Math.max(0, inputTok - cacheRead - cacheWrite);
    const total = inTok;
    // Per-row model lookup: use row's model if present, else fall back to session default
    const modelId = r.model || defaultModel;
    const key = modelId ?? '';
    let cost = costCache.get(key);
    if (cost === undefined) {
      cost = readCostTable(modelId);
      costCache.set(key, cost);
    }
    const callCost = cost
      ? (fresh * cost.input + outTok * cost.output + cacheRead * cost.cacheRead + cacheWrite * cost.cacheWrite) /
        1_000_000
      : 0;
    totalMessages++;
    totalTokens += total;
    totalInputTokens += fresh;
    totalOutputTokens += outTok;
    totalCacheRead += cacheRead;
    totalCacheWrite += cacheWrite;
    totalReasoningTokens += reasoningTokens;
    totalCost += callCost;
    for (let i = 0; i < buckets.length; i++) {
      if (ts >= buckets[i].startMs && ts < buckets[i].endMs) {
        daily[i].messages++;
        daily[i].tokens += total;
        daily[i].inputTokens += fresh;
        daily[i].outputTokens += outTok;
        daily[i].cacheRead += cacheRead;
        daily[i].cacheWrite += cacheWrite;
        daily[i].reasoningTokens += reasoningTokens;
        daily[i].cost += callCost;
        break;
      }
    }
    const d = new Date(ts);
    heat[d.getDay()][d.getHours()]++;
    // Track per-model usage
    if (modelId) {
      const existing = byModelMap.get(modelId);
      if (existing) {
        existing.messages++;
        existing.tokens += total;
        existing.inputTokens += fresh;
        existing.outputTokens += outTok;
        existing.cacheRead += cacheRead;
        existing.cacheWrite += cacheWrite;
        existing.reasoningTokens += reasoningTokens;
        existing.cost += callCost;
      } else {
        byModelMap.set(modelId, {
          model: modelId,
          messages: 1,
          tokens: total,
          inputTokens: fresh,
          outputTokens: outTok,
          cacheRead,
          cacheWrite,
          reasoningTokens,
          cost: callCost,
        });
      }
    }
  }
  for (const b of daily) {
    // cache_read / totalInput(fresh + cacheRead + cacheWrite): the fraction of
    // the prompt served from cache (cc-switch cacheable_input semantics).
    const totalInput = b.inputTokens + b.cacheRead + b.cacheWrite;
    b.cacheHitRate = totalInput > 0 ? b.cacheRead / totalInput : 0;
  }
  const cells: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++)
    {for (let hour = 0; hour < 24; hour++) {
      if (heat[day][hour] > 0) cells.push({ day, hour, count: heat[day][hour] });
    }}
  const byModel = Array.from(byModelMap.values()).sort((a, b) => b.cost - a.cost);
  return {
    id: '',
    daily,
    heatmap: cells,
    totalMessages,
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalCacheRead,
    totalCacheWrite,
    totalReasoningTokens,
    totalCost,
    byModel,
  };
}

function zeroUsage(id: string, buckets: { date: string; startMs: number; endMs: number }[]): SessionUsage {
  return {
    id,
    daily: buckets.map((b) => ({
      date: b.date,
      messages: 0,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoningTokens: 0,
      cacheHitRate: 0,
      cost: 0,
    })),
    heatmap: [],
    totalMessages: 0,
    totalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheRead: 0,
    totalCacheWrite: 0,
    totalReasoningTokens: 0,
    totalCost: 0,
    byModel: [],
  };
}

function sumUsage(parts: SessionUsage[]): SessionUsage {
  const daily: DailyBucket[] =
    parts[0]?.daily.map((b) => ({
      date: b.date,
      messages: 0,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoningTokens: 0,
      cacheHitRate: 0,
      cost: 0,
    })) ?? [];
  const heat = emptyHeatmap();
  const byModelMap = new Map<string, ModelUsage>();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  for (const p of parts) {
    for (let i = 0; i < daily.length; i++) {
      daily[i].messages += p.daily[i]?.messages ?? 0;
      daily[i].tokens += p.daily[i]?.tokens ?? 0;
      daily[i].inputTokens += p.daily[i]?.inputTokens ?? 0;
      daily[i].outputTokens += p.daily[i]?.outputTokens ?? 0;
      daily[i].cacheRead += p.daily[i]?.cacheRead ?? 0;
      daily[i].cacheWrite += p.daily[i]?.cacheWrite ?? 0;
      daily[i].reasoningTokens += p.daily[i]?.reasoningTokens ?? 0;
      daily[i].cost += p.daily[i]?.cost ?? 0;
    }
    for (const cell of p.heatmap) heat[cell.day][cell.hour] += cell.count;
    totalMessages += p.totalMessages;
    totalTokens += p.totalTokens;
    totalInputTokens += p.totalInputTokens ?? 0;
    totalOutputTokens += p.totalOutputTokens ?? 0;
    totalCacheRead += p.totalCacheRead;
    totalCacheWrite += p.totalCacheWrite;
    totalReasoningTokens += p.totalReasoningTokens ?? 0;
    totalCost += p.totalCost;
    // Merge byModel arrays
    for (const m of p.byModel ?? []) {
      const existing = byModelMap.get(m.model);
      if (existing) {
        existing.messages += m.messages;
        existing.tokens += m.tokens;
        existing.inputTokens += m.inputTokens;
        existing.outputTokens += m.outputTokens;
        existing.cacheRead += m.cacheRead;
        existing.cacheWrite += m.cacheWrite;
        existing.reasoningTokens += m.reasoningTokens ?? 0;
        existing.cost += m.cost;
      } else {
        byModelMap.set(m.model, { ...m });
      }
    }
  }
  for (const b of daily) {
    // cache_read / totalInput(fresh + cacheRead + cacheWrite) — see foldRows.
    const totalInput = b.inputTokens + b.cacheRead + b.cacheWrite;
    b.cacheHitRate = totalInput > 0 ? b.cacheRead / totalInput : 0;
  }
  const heatmap: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++)
    {for (let hour = 0; hour < 24; hour++) {
      if (heat[day][hour] > 0) heatmap.push({ day, hour, count: heat[day][hour] });
    }}
  const byModel = Array.from(byModelMap.values()).sort((a, b) => b.cost - a.cost);
  return {
    id: 'all',
    daily,
    heatmap,
    totalMessages,
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalCacheRead,
    totalCacheWrite,
    totalReasoningTokens,
    totalCost,
    byModel,
  };
}

app.get('/aggregate', async (c) => {
  const raw = c.req.query('days');
  const days = Number(raw);
  if (!raw || !Number.isFinite(days) || days < 1) {
    return c.json({ error: 'Query parameter `days` is required (positive integer).' }, 400);
  }
  const sessionFilter = c.req.query('session');
  const buckets = buildDailyBuckets(Math.floor(days));
  // Cache on usage.db (the rows) + the sessions dir (membership changes:
  // create/delete moves the parent dir mtime).
  const all = await listSessions();
  const sessionsDir = join(getLuckyDir(), 'sessions');
  const cacheKey = `usage:aggregate:${Math.floor(days)}:${sessionFilter ?? 'all'}`;

  // Pre-serialise to skip c.json's per-poll JSON.stringify.
  const body = await cachedJsonString(cacheKey, [usageDbFile(), sessionsDir], async () => {
    const rows = loadAllUsageRows();
    const byThread = new Map<string, UsageRow[]>();
    for (const r of rows) {
      let a = byThread.get(r.threadId);
      if (!a) {
        a = [];
        byThread.set(r.threadId, a);
      }
      a.push(r);
    }
    const parts: SessionUsage[] = [];
    const seen = new Set<string>();
    for (const s of all) {
      seen.add(s.id);
      try {
        // Pass the session's default model as a fallback for rows without modelName
        parts.push({ ...foldRows(byThread.get(s.id) ?? [], buckets, s.model), id: s.id });
      } catch (e) {
        log.warn({ sessionId: s.id, err: (e as Error).message }, 'aggregate: skip session');
        parts.push(zeroUsage(s.id, buckets));
      }
    }
    // Orphan threads — sessions deleted since their usage rows were written.
    // Usage survives deletion (global store), so their buckets stay visible.
    for (const [tid, rs] of byThread) {
      if (seen.has(tid)) continue;
      try {
        parts.push({ ...foldRows(rs, buckets), id: tid });
      } catch {
        /* skip unreadable */
      }
    }
    const filtered = sessionFilter ? parts.filter((p) => p.id === sessionFilter) : parts;
    const total = sumUsage(filtered);
    const rangeStart = buckets[0]?.date ?? '';
    const rangeEnd = buckets[buckets.length - 1]?.date ?? '';
    const out: AggregateUsage = { days, rangeStart, rangeEnd, all: total, bySession: filtered };
    log.info({ days, sessions: filtered.length }, 'aggregate');
    return out;
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

/** Single-session usage — folds ONLY this session's rows from the global
 *  store. The cheap, non-fan-out path a status-bar poll or `lucky usage`
 *  hits. Works for deleted sessions too (usage survives). Cache key covers
 *  usage.db only. */
app.get('/session/:id', async (c) => {
  const id = c.req.param('id');
  const raw = c.req.query('days');
  const days = raw && Number.isFinite(Number(raw)) && Number(raw) >= 1 ? Math.floor(Number(raw)) : 30;
  const buckets = buildDailyBuckets(days);
  const cacheKey = `usage:session:${id}:${days}`;
  const body = await cachedJsonString(cacheKey, [usageDbFile()], async () => {
    // Live-session default model prices rows lacking a modelName; deleted
    // sessions have none, so those rows just cost 0.
    const cfg = await getSession(id);
    const u = foldRows(loadUsageRows(id), buckets, cfg?.config?.model);
    log.info({ sessionId: id, days, messages: u.totalMessages }, 'session usage');
    return { ...u, id };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

// ── cc-switch 同款：请求日志 / Provider 统计 / 模型统计 / 趋势 ─────────────
// 来源 = usage_log（每行一次 LLM 调用）。cost 优先用写路径存下的明细；历史行
// 没有则按模型定价重算（computeCallCost，与写路径同公式）。

function parseRange(q: Record<string, string | undefined>): { startMs: number | null; endMs: number | null } {
  const s = q.startDate;
  const e = q.endDate;
  return {
    startMs: s != null && Number.isFinite(Number(s)) ? Number(s) : null,
    endMs: e != null && Number.isFinite(Number(e)) ? Number(e) : null,
  };
}

/** 单行 fresh input（输入·未命中）与总成本。 */
function rowFreshCost(r: UsageRow): { fresh: number; costUsd: string } {
  const inputTok = r.inputTokens ?? Math.max(0, (r.totalTokens ?? 0) - (r.outputTokens ?? 0));
  const fresh = Math.max(0, inputTok - (r.cacheRead ?? 0) - (r.cacheWrite ?? 0));
  const costUsd =
    r.totalCostUsd ??
    computeCallCost(r.model, fresh, r.outputTokens ?? 0, r.cacheRead ?? 0, r.cacheWrite ?? 0).totalCostUsd;
  return { fresh, costUsd };
}

function inRange(r: UsageRow, s: number | null, e: number | null): boolean {
  return (s == null || r.createdAt >= s) && (e == null || r.createdAt <= e);
}

app.get('/request-logs', async (c) => {
  const page = Math.max(0, Math.floor(Number(c.req.query('page') ?? 0) || 0));
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(c.req.query('pageSize') ?? 20) || 20)));
  const { startMs, endMs } = parseRange(c.req.query());
  const statusCode = c.req.query('statusCode') != null ? Number(c.req.query('statusCode')) : null;
  const session = c.req.query('session');
  const cacheKey = `usage:request-logs:${page}:${pageSize}:${startMs ?? 0}:${endMs ?? 0}:${statusCode ?? -1}:${session ?? ''}`;
  const body = await cachedJsonString(cacheKey, [usageDbFile()], async () => {
    const rows = loadAllUsageRows()
      .filter(
        (r) =>
          (session == null || r.threadId === session) &&
          inRange(r, startMs, endMs) &&
          (statusCode == null || (r.statusCode ?? 200) === statusCode)
      )
      .sort((a, b) => b.createdAt - a.createdAt); // newest first — page 0 = latest logs
    const total = rows.length;
    const data = rows.slice(page * pageSize, (page + 1) * pageSize).map((r) => {
      const { fresh, costUsd } = rowFreshCost(r);
      return {
        requestId: r.messageId,
        provider: r.provider ?? 'unknown',
        model: r.model ?? '',
        inputTokens: fresh,
        outputTokens: r.outputTokens ?? 0,
        cacheRead: r.cacheRead ?? 0,
        cacheWrite: r.cacheWrite ?? 0,
        totalCostUsd: costUsd,
        latencyMs: r.latencyMs,
        statusCode: r.statusCode ?? 200,
        createdAt: r.createdAt,
        dataSource: 'agent',
      };
    });
    return { data, total, page, pageSize };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/provider-stats', async (c) => {
  const { startMs, endMs } = parseRange(c.req.query());
  const session = c.req.query('session');
  const cacheKey = `usage:provider-stats:${startMs ?? 0}:${endMs ?? 0}:${session ?? ''}`;
  const body = await cachedJsonString(cacheKey, [usageDbFile()], async () => {
    const map = new Map<
      string,
      { requests: number; tokens: number; cost: number; latencySum: number; latencyN: number; successCount: number }
    >();
    for (const r of loadAllUsageRows()) {
      if (session != null && r.threadId !== session) continue;
      if (!inRange(r, startMs, endMs)) continue;
      const p = r.provider ?? 'unknown';
      let e = map.get(p);
      if (!e) {
        e = { requests: 0, tokens: 0, cost: 0, latencySum: 0, latencyN: 0, successCount: 0 };
        map.set(p, e);
      }
      e.requests++;
      e.tokens += r.totalTokens ?? 0;
      e.cost += parseFloat(rowFreshCost(r).costUsd);
      if (r.statusCode === 200) e.successCount++;
      if (r.latencyMs != null) {
        e.latencySum += r.latencyMs;
        e.latencyN++;
      }
    }
    return Array.from(map.entries())
      .map(([provider, e]) => ({
        provider,
        requests: e.requests,
        tokens: e.tokens,
        cost: e.cost.toFixed(6),
        successRate: e.requests > 0 ? Math.round((e.successCount / e.requests) * 100) : 100,
        avgLatencyMs: e.latencyN > 0 ? Math.round(e.latencySum / e.latencyN) : 0,
      }))
      .sort((a, b) => parseFloat(b.cost) - parseFloat(a.cost));
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/model-stats', async (c) => {
  const { startMs, endMs } = parseRange(c.req.query());
  const session = c.req.query('session');
  const cacheKey = `usage:model-stats:${startMs ?? 0}:${endMs ?? 0}:${session ?? ''}`;
  const body = await cachedJsonString(cacheKey, [usageDbFile()], async () => {
    const map = new Map<string, { requests: number; tokens: number; cost: number }>();
    for (const r of loadAllUsageRows()) {
      if (session != null && r.threadId !== session) continue;
      if (!inRange(r, startMs, endMs)) continue;
      const m = r.model ?? 'unknown';
      let e = map.get(m);
      if (!e) {
        e = { requests: 0, tokens: 0, cost: 0 };
        map.set(m, e);
      }
      e.requests++;
      e.tokens += r.totalTokens ?? 0;
      e.cost += parseFloat(rowFreshCost(r).costUsd);
    }
    return Array.from(map.entries())
      .map(([model, e]) => ({
        model,
        requests: e.requests,
        tokens: e.tokens,
        cost: e.cost.toFixed(6),
        avgCostPerRequest: e.requests > 0 ? (e.cost / e.requests).toFixed(6) : '0.000000',
      }))
      .sort((a, b) => parseFloat(b.cost) - parseFloat(a.cost));
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

app.get('/trends', async (c) => {
  const { startMs, endMs } = parseRange(c.req.query());
  const session = c.req.query('session');
  const now = Date.now();
  const s = startMs ?? now - 29 * 86_400_000;
  const e = endMs ?? now;
  const isHourly = e - s <= 24 * 3_600_000;
  const cacheKey = `usage:trends:v2:${s}:${e}:${session ?? ''}`;
  const body = await cachedJsonString(cacheKey, [usageDbFile()], async () => {
    const pad = (n: number) => String(n).padStart(2, '0');
    // 本地时区桶（与 aggregate 一致），每日 YYYY-MM-DD / 每小时 YYYY-MM-DDTHH:00。
    const bucketKey = (ts: number) => {
      const d = new Date(ts);
      const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return isHourly ? `${base}T${pad(d.getHours())}:00` : base;
    };
    const buckets = new Map<
      string,
      { date: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }
    >();
    // 零填充空桶：近 N 天每天（/ 每小时）一个桶，保证趋势图连续。
    if (isHourly) {
      for (let t = Math.floor(s / 3_600_000) * 3_600_000; t <= e; t += 3_600_000) {
        const k = bucketKey(t);
        buckets.set(k, { date: k, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
      }
    } else {
      const day = new Date(s);
      day.setHours(0, 0, 0, 0);
      for (let t = day.getTime(); t <= e; t += 86_400_000) {
        const k = bucketKey(t);
        buckets.set(k, { date: k, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
      }
    }
    for (const r of loadAllUsageRows()) {
      if (session != null && r.threadId !== session) continue;
      if (r.createdAt < s || r.createdAt > e) continue;
      const k = bucketKey(r.createdAt);
      const b = buckets.get(k) ?? { date: k, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      const { fresh, costUsd } = rowFreshCost(r);
      b.input += fresh;
      b.output += r.outputTokens ?? 0;
      b.cacheRead += r.cacheRead ?? 0;
      b.cacheWrite += r.cacheWrite ?? 0;
      b.cost += parseFloat(costUsd);
      buckets.set(k, b);
    }
    return Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

export default app;
