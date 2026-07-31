// Usage — aggregate per-day / per-session token usage.
//
// Source of truth: the LangGraph checkpoint. Each AI message carries
// `usage_metadata` (provider-reported token counts + cache info) and
// `additional_kwargs.createdAt` (the wall-clock time of that LLM call,
// set by `callModel` in agents/nodes.ts). The per-day aggregator
// walks the checkpoint messages of every session and buckets by
// date. No file log, no event store — single source of truth.

import { Hono } from "hono";
import { join } from "path";
import { listSessions, getSession } from "@/services/session/sessions.js";
import { loadAllHistoricalMessages, type SessionMessage } from "@/services/session/sessions.js";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import logger from "@/utils/logger.js";

const log = logger("usage-route");

const app = new Hono();

interface DailyBucket { date: string; messages: number; tokens: number; inputTokens: number; cacheRead: number; cacheWrite: number; reasoningTokens: number; cacheHitRate: number; cost: number }
interface HeatmapCell { day: number; hour: number; count: number }
interface ModelUsage { model: string; messages: number; tokens: number; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; reasoningTokens: number; cost: number }
interface SessionUsage { id: string; daily: DailyBucket[]; heatmap: HeatmapCell[]; totalMessages: number; totalTokens: number; totalCacheRead: number; totalCacheWrite: number; totalReasoningTokens: number; totalCost: number; byModel: ModelUsage[] }
interface AggregateUsage { days: number; rangeStart: string; rangeEnd: string; all: SessionUsage; bySession: SessionUsage[] }

function buildDailyBuckets(days: number): { date: string; startMs: number; endMs: number }[] {
  const buckets: { date: string; startMs: number; endMs: number }[] = [];
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * 86_400_000;
    const d = new Date(start);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
function readCostTable(modelId?: string): { input: number; output: number; cacheRead: number; cacheWrite: number } | null {
  try {
    if (!modelId) return null;
    const m = getEffectiveModelConfig(modelId)?.model;
    return m?.cost ? { ...m.cost } : null;
  } catch { return null; }
}

/** Convert SessionMessage[] (from loadAllHistoricalMessages) into
 *  per-day buckets. AI messages carry usage_metadata → real token
 *  numbers. Human / tool / system messages don't carry usage
 *  (they're free), so we only count messages whose role is
 *  "assistant" and have usage data — that maps exactly to one
 *  LLM call per day-bucket. Walking the full checkpoint history
 *  (not just the latest) is what makes these numbers compaction-
 *  immutable: pre-compaction AI messages still live in older
 *  checkpoints, with their `usage_metadata` intact.
 *
 *  Per-model costing: each AI message's modelName is looked up in the
 *  provider catalog; missing model names fall back to the session's default. */
function foldMessages(messages: SessionMessage[], buckets: { date: string; startMs: number; endMs: number }[], defaultModel?: string): SessionUsage {
  const daily: DailyBucket[] = buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0, inputTokens: 0, cacheRead: 0, cacheWrite: 0, reasoningTokens: 0, cacheHitRate: 0, cost: 0 }));
  const heat = emptyHeatmap();
  const byModelMap = new Map<string, ModelUsage>();
  // Per-fold cost-table memo: modelId set is tiny but message count can be in
  // the hundreds, so without this readCostTable re-queries the catalog once per
  // message (N calls for a finite model set). Key is "" for messages with none.
  const costCache = new Map<string, ReturnType<typeof readCostTable>>();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    // Use the per-message timestamp — callModel stamped it on the
    // AI message, so it reflects when the LLM call actually happened
    // (not whenever a future checkpoint read happens to walk past).
    const ts = m.createdAt;
    if (typeof ts !== "number" || !Number.isFinite(ts)) continue;
    // usageTokens is provider total_tokens (input + output); the token COUNT
    // uses it directly. For COST, decompose: non-cached input at the input
    // rate, cache_read at the cache-read rate, cache_write at the cache-write
    // rate, output at the output rate. The old formula multiplied
    // total_tokens by the input rate — charging every output token at the
    // input rate and double-counting cache_read.
    const inTok = m.usageTokens ?? 0;
    const outTok = m.outputTokens ?? 0;
    const cacheRead = m.cacheRead ?? 0;
    const cacheWrite = m.cacheWrite ?? 0;
    const reasoningTokens = m.reasoningTokens ?? 0;
    const inputTok = m.inputTokens ?? Math.max(0, inTok - outTok);
    const nonCachedInput = Math.max(0, inputTok - cacheRead);
    const total = inTok;
    // Per-message model lookup: use message's modelName if present, else fall back to session default
    const modelId = m.modelName || defaultModel;
    const key = modelId ?? "";
    let cost = costCache.get(key);
    if (cost === undefined) { cost = readCostTable(modelId); costCache.set(key, cost); }
    const callCost = cost ? (nonCachedInput * cost.input + outTok * cost.output + cacheRead * cost.cacheRead + cacheWrite * cost.cacheWrite) / 1_000_000 : 0;
    totalMessages++;
    totalTokens += total;
    totalCacheRead += cacheRead;
    totalCacheWrite += cacheWrite;
    totalReasoningTokens += reasoningTokens;
    totalCost += callCost;
    for (let i = 0; i < buckets.length; i++) {
      if (ts >= buckets[i].startMs && ts < buckets[i].endMs) {
        daily[i].messages++;
        daily[i].tokens += total;
        daily[i].inputTokens += inputTok;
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
        existing.inputTokens += inputTok;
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
          inputTokens: inputTok,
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
    // cache_read / input_tokens: the fraction of the prompt served from the
    // cache. Denominator is input_tokens (which includes cache_read on
    // OpenAI-compatible providers), not total_tokens — folding output in
    // understates the rate.
    b.cacheHitRate = b.inputTokens > 0 ? b.cacheRead / b.inputTokens : 0;
  }
  const cells: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) cells.push({ day, hour, count: heat[day][hour] });
  }
  const byModel = Array.from(byModelMap.values()).sort((a, b) => b.cost - a.cost);
  return { id: "", daily, heatmap: cells, totalMessages, totalTokens, totalCacheRead, totalCacheWrite, totalReasoningTokens, totalCost, byModel };
}

function zeroUsage(id: string, buckets: { date: string; startMs: number; endMs: number }[]): SessionUsage {
  return {
    id,
    daily: buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0, inputTokens: 0, cacheRead: 0, cacheWrite: 0, reasoningTokens: 0, cacheHitRate: 0, cost: 0 })),
    heatmap: [],
    totalMessages: 0,
    totalTokens: 0,
    totalCacheRead: 0,
    totalCacheWrite: 0,
    totalReasoningTokens: 0,
    totalCost: 0,
    byModel: [],
  };
}

function sumUsage(parts: SessionUsage[]): SessionUsage {
  const daily: DailyBucket[] = parts[0]?.daily.map((b) => ({ date: b.date, messages: 0, tokens: 0, inputTokens: 0, cacheRead: 0, cacheWrite: 0, reasoningTokens: 0, cacheHitRate: 0, cost: 0 })) ?? [];
  const heat = emptyHeatmap();
  const byModelMap = new Map<string, ModelUsage>();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  for (const p of parts) {
    for (let i = 0; i < daily.length; i++) {
      daily[i].messages += p.daily[i]?.messages ?? 0;
      daily[i].tokens += p.daily[i]?.tokens ?? 0;
      daily[i].inputTokens += p.daily[i]?.inputTokens ?? 0;
      daily[i].cacheRead += p.daily[i]?.cacheRead ?? 0;
      daily[i].cacheWrite += p.daily[i]?.cacheWrite ?? 0;
      daily[i].reasoningTokens += p.daily[i]?.reasoningTokens ?? 0;
      daily[i].cost += p.daily[i]?.cost ?? 0;
    }
    for (const cell of p.heatmap) heat[cell.day][cell.hour] += cell.count;
    totalMessages += p.totalMessages;
    totalTokens += p.totalTokens;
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
    // cache_read / input_tokens (see foldMessages); total_tokens denominator
    // would understate the rate by folding in output.
    b.cacheHitRate = b.inputTokens > 0 ? b.cacheRead / b.inputTokens : 0;
  }
  const heatmap: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) heatmap.push({ day, hour, count: heat[day][hour] });
  }
  const byModel = Array.from(byModelMap.values()).sort((a, b) => b.cost - a.cost);
  return { id: "all", daily, heatmap, totalMessages, totalTokens, totalCacheRead, totalCacheWrite, totalReasoningTokens, totalCost, byModel };
}

app.get("/aggregate", async (c) => {
  const raw = c.req.query("days");
  const days = Number(raw);
  if (!raw || !Number.isFinite(days) || days < 1) {
    return c.json({ error: "Query parameter `days` is required (positive integer)." }, 400);
  }
  const sessionFilter = c.req.query("session");
  const buckets = buildDailyBuckets(Math.floor(days));
  // Cache the whole walk on sessions dir + every checkpoints.db.
  // WAL mtime is unstable (SQLite recreates it on every checkpoint) —
  // exclude it from the cache key, see loadFullMessages in sessions.ts.
  const all = await listSessions();
  const sessionsDir = join(getLuckyDir(), "sessions");
  const sessionFiles: string[] = [sessionsDir];
  for (const s of all) {
    sessionFiles.push(join(sessionsDir, s.id, "checkpoints.db"));
  }
  const cacheKey = `usage:aggregate:${Math.floor(days)}:${sessionFilter ?? "all"}`;

  // Pre-serialise to skip c.json's per-poll JSON.stringify.
  const body = await cachedJsonString(cacheKey, sessionFiles, async () => {
    const parts: SessionUsage[] = await Promise.all(
      all.map(async (s) => {
        try {
          // Full-history walker (union + dedupe) so per-day buckets
          // stay correct across compactions. loadFullMessages would
          // drop pre-compaction turns.
          const msgs = await loadAllHistoricalMessages(s.id);
          // Pass the session's default model as a fallback for messages without modelName
          const u = foldMessages(msgs, buckets, s.model);
          return { ...u, id: s.id };
        } catch (e) {
          log.warn({ sessionId: s.id, err: (e as Error).message }, "aggregate: skip session");
          return zeroUsage(s.id, buckets);
        }
      }),
    );
    const filtered = sessionFilter ? parts.filter((p) => p.id === sessionFilter) : parts;
    const total = sumUsage(filtered);
    const rangeStart = buckets[0]?.date ?? "";
    const rangeEnd = buckets[buckets.length - 1]?.date ?? "";
    const out: AggregateUsage = { days, rangeStart, rangeEnd, all: total, bySession: filtered };
    log.info({ days, sessions: filtered.length }, "aggregate");
    return out;
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

/** Single-session usage — loads ONLY this session's history instead of
 *  walking every session like /aggregate. The cheap, non-fan-out path a
 *  status-bar poll or `lucky usage` hits. Cache key covers both files the
 *  loader reads: checkpoints.db (the token source) and session.json (the
 *  default model that prices messages lacking a modelName). */
app.get("/session/:id", async (c) => {
  const id = c.req.param("id");
  const raw = c.req.query("days");
  const days = raw && Number.isFinite(Number(raw)) && Number(raw) >= 1 ? Math.floor(Number(raw)) : 30;
  const buckets = buildDailyBuckets(days);
  const sessionDir = join(getLuckyDir(), "sessions", id);
  const cacheKey = `usage:session:${id}:${days}`;
  const body = await cachedJsonString(cacheKey, [join(sessionDir, "checkpoints.db"), join(sessionDir, "session.json")], async () => {
    const cfg = await getSession(id);
    try {
      const msgs = await loadAllHistoricalMessages(id);
      const u = foldMessages(msgs, buckets, cfg?.config?.model);
      log.info({ sessionId: id, days, messages: u.totalMessages }, "session usage");
      return { ...u, id };
    } catch (e) {
      log.warn({ sessionId: id, err: (e as Error).message }, "session usage: unreadable");
      return zeroUsage(id, buckets);
    }
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

export default app;