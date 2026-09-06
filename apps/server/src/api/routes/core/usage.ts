// Usage — aggregate per-day / per-session token usage.
//
// The legacy global usage store (~/.lucky/usage.db) was removed with the
// checkpoint tree it lived in. The dsh-native replacement — folding
// `assistant/message` TokenUsage off the session logs — is tracked
// separately; every endpoint answers shape-compatible empty data and flags
// `available: false` so dashboards render an honest zero state instead of
// stale numbers.

import { Hono } from 'hono';

const app = new Hono();

function zeroUsage(id: string, buckets: { date: string }[]): Record<string, unknown> {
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

function buildDailyBuckets(days: number): { date: string }[] {
  const buckets: { date: string }[] = [];
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayStart - i * 86_400_000);
    buckets.push({
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    });
  }
  return buckets;
}

app.get('/aggregate', async (c) => {
  const raw = c.req.query('days');
  const days = Number(raw);
  if (!raw || !Number.isFinite(days) || days < 1) {
    return c.json({ error: 'Query parameter `days` is required (positive integer).' }, 400);
  }
  const sessionFilter = c.req.query('session');
  const parts = (sessionFilter ? [sessionFilter] : []).map((id) => zeroUsage(id, buildDailyBuckets(Math.floor(days))));
  return c.json({
    available: false,
    days: Math.floor(days),
    rangeStart: buckets0Date(Math.floor(days)),
    rangeEnd: todayDate(),
    all: zeroUsage('__all__', buildDailyBuckets(Math.floor(days))),
    bySession: parts,
  });
});

function todayDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function buckets0Date(days: number): string {
  return buildDailyBuckets(days)[0]?.date ?? todayDate();
}

app.get('/session/:id', async (c) => {
  const id = c.req.param('id');
  const raw = c.req.query('days');
  const days = raw && Number.isFinite(Number(raw)) && Number(raw) >= 1 ? Math.floor(Number(raw)) : 30;
  return c.json({ available: false, ...zeroUsage(id, buildDailyBuckets(days)) });
});

app.get('/request-logs', async (c) => {
  const page = Math.max(0, Math.floor(Number(c.req.query('page') ?? 0) || 0));
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(c.req.query('pageSize') ?? 20) || 20)));
  return c.json({ available: false, data: [], total: 0, page, pageSize });
});

app.get('/provider-stats', async (c) => {
  return c.json([]);
});

app.get('/model-stats', async (c) => {
  return c.json([]);
});

app.get('/trends', async (c) => {
  return c.json([]);
});

export default app;
