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
import { listSessions } from "@/services/sessions.js";
import { loadAllHistoricalMessages, type SessionMessage } from "@/services/sessions.js";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers.js";
import { cachedJsonString } from "@/services/cache.js";
import logger from "@/utils/logger.js";

const log = logger("usage-route");

const app = new Hono();

interface DailyBucket { date: string; messages: number; tokens: number; cacheRead: number; cacheWrite: number; cacheHitRate: number; cost: number }
interface HeatmapCell { day: number; hour: number; count: number }
interface SessionUsage { id: string; daily: DailyBucket[]; heatmap: HeatmapCell[]; totalMessages: number; totalTokens: number; totalCacheRead: number; totalCacheWrite: number; totalCost: number }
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

/** Read the model's pricing table once at request time. The cost
 *  fields are per-1M-tokens USD; cache_creation is the cache-write
 *  rate (Anthropic's 1.25× input) and cache_read is the cache-hit
 *  rate (Anthropic's 0.1× input). When a model has no `cost` config
 *  we fall back to 0 — the dashboard just doesn't show a cost. */
function readCostTable(): { input: number; output: number; cacheRead: number; cacheWrite: number } | null {
  try {
    const cfg = loadConfig();
    const m = getEffectiveModelConfig(cfg.defaults.model.primary)?.model;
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
 *  checkpoints, with their `usage_metadata` intact. */
function foldMessages(messages: SessionMessage[], buckets: { date: string; startMs: number; endMs: number }[], cost: { input: number; output: number; cacheRead: number; cacheWrite: number } | null): SessionUsage {
  const daily: DailyBucket[] = buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0, cacheRead: 0, cacheWrite: 0, cacheHitRate: 0, cost: 0 }));
  const heat = emptyHeatmap();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalCost = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    // Use the per-message timestamp — callModel stamped it on the
    // AI message, so it reflects when the LLM call actually happened
    // (not whenever a future checkpoint read happens to walk past).
    const ts = m.createdAt;
    if (typeof ts !== "number" || !Number.isFinite(ts)) continue;
    const inTok = m.usageTokens ?? 0;
    // `outputTokens` is now a real field on SessionMessage (extracted
    // from `usage_metadata.output_tokens`); absent on providers that
    // don't report it. `?? 0` keeps the cost formula well-defined.
    const outTok = m.outputTokens ?? 0;
    const total = inTok;
    const cacheRead = m.cacheRead ?? 0;
    const cacheWrite = m.cacheWrite ?? 0;
    const callCost = cost ? (inTok * cost.input + outTok * cost.output + cacheRead * cost.cacheRead + cacheWrite * cost.cacheWrite) / 1_000_000 : 0;
    totalMessages++;
    totalTokens += total;
    totalCacheRead += cacheRead;
    totalCacheWrite += cacheWrite;
    totalCost += callCost;
    for (let i = 0; i < buckets.length; i++) {
      if (ts >= buckets[i].startMs && ts < buckets[i].endMs) {
        daily[i].messages++;
        daily[i].tokens += total;
        daily[i].cacheRead += cacheRead;
        daily[i].cacheWrite += cacheWrite;
        daily[i].cost += callCost;
        break;
      }
    }
    const d = new Date(ts);
    heat[d.getDay()][d.getHours()]++;
  }
  for (const b of daily) {
    // Conventional cache-hit rate: cache_read / input_tokens (i.e. the
    // fraction of the prompt that came from the prompt cache). The
    // previous formula used `cacheRead + tokens` as the denominator,
    // which double-counted cache_read (since `tokens` already includes
    // it) and reported a number strictly below industry standard
    // (Anthropic Console / OpenAI Dashboard both use this formula).
    b.cacheHitRate = b.tokens > 0 ? b.cacheRead / b.tokens : 0;
  }
  const cells: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) cells.push({ day, hour, count: heat[day][hour] });
  }
  return { id: "", daily, heatmap: cells, totalMessages, totalTokens, totalCacheRead, totalCacheWrite, totalCost };
}

function zeroUsage(id: string, buckets: { date: string; startMs: number; endMs: number }[]): SessionUsage {
  return {
    id,
    daily: buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0, cacheRead: 0, cacheWrite: 0, cacheHitRate: 0, cost: 0 })),
    heatmap: [],
    totalMessages: 0,
    totalTokens: 0,
    totalCacheRead: 0,
    totalCacheWrite: 0,
    totalCost: 0,
  };
}

function sumUsage(parts: SessionUsage[]): SessionUsage {
  const daily: DailyBucket[] = parts[0]?.daily.map((b) => ({ date: b.date, messages: 0, tokens: 0, cacheRead: 0, cacheWrite: 0, cacheHitRate: 0, cost: 0 })) ?? [];
  const heat = emptyHeatmap();
  let totalMessages = 0;
  let totalTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalCost = 0;
  for (const p of parts) {
    for (let i = 0; i < daily.length; i++) {
      daily[i].messages += p.daily[i]?.messages ?? 0;
      daily[i].tokens += p.daily[i]?.tokens ?? 0;
      daily[i].cacheRead += p.daily[i]?.cacheRead ?? 0;
      daily[i].cacheWrite += p.daily[i]?.cacheWrite ?? 0;
      daily[i].cost += p.daily[i]?.cost ?? 0;
    }
    for (const cell of p.heatmap) heat[cell.day][cell.hour] += cell.count;
    totalMessages += p.totalMessages;
    totalTokens += p.totalTokens;
    totalCacheRead += p.totalCacheRead;
    totalCacheWrite += p.totalCacheWrite;
    totalCost += p.totalCost;
  }
  for (const b of daily) {
    // Same formula as `singleSessionUsage` above: cache_read / input_tokens.
    // The previous `cacheRead + tokens` denominator double-counted cache_read.
    b.cacheHitRate = b.tokens > 0 ? b.cacheRead / b.tokens : 0;
  }
  const heatmap: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) heatmap.push({ day, hour, count: heat[day][hour] });
  }
  return { id: "all", daily, heatmap, totalMessages, totalTokens, totalCacheRead, totalCacheWrite, totalCost };
}

app.get("/aggregate", async (c) => {
  const raw = c.req.query("days");
  const days = Number(raw);
  if (!raw || !Number.isFinite(days) || days < 1) {
    return c.json({ error: "Query parameter `days` is required (positive integer)." }, 400);
  }
  const sessionFilter = c.req.query("session");
  const buckets = buildDailyBuckets(Math.floor(days));
  // The aggregate walks every session's full checkpoint history.
  // The renderer can poll this on every settings paint, so the
  // WHOLE computation is cached on the union of (sessions dir +
  // every checkpoints.db + every checkpoints.db-wal). One mtime
  // check skips the entire walk; a fresh session turn only
  // invalidates its own two files.
  const all = await listSessions();
  const sessionsDir = join(getLuckyDir(), "sessions");
  const sessionFiles: string[] = [sessionsDir];
  for (const s of all) {
    sessionFiles.push(join(sessionsDir, s.id, "checkpoints.db"));
    sessionFiles.push(join(sessionsDir, s.id, "checkpoints.db-wal"));
  }
  // Cache key includes the days + session filter so different
  // ranges don't collide in the same entry.
  const cacheKey = `usage:aggregate:${Math.floor(days)}:${sessionFilter ?? "all"}`;

  // Pre-serialised: usage.aggregate can be 100 KB+ for a busy
  // month. `c.json` would re-stringify on every poll; we pay
  // JSON.stringify exactly once per cache fill.
  const body = await cachedJsonString(cacheKey, sessionFiles, async () => {
    const cost = readCostTable();

    // Read each session's checkpoint in parallel and fold its AI
    // messages into the per-day buckets. For a single-user local
    // tool with a handful of sessions this is bounded IO; the
    // alternative (a JSONL event log) added disk churn without
    // changing the answer.
    const parts: SessionUsage[] = await Promise.all(
      all.map(async (s) => {
        try {
          // Read the full checkpoint history (union of every AI
          // message the session has ever produced, deduped by id)
          // so the per-day buckets stay correct across compactions.
          // `loadFullMessages` would drop pre-compaction turns; we
          // do NOT want that here.
          const msgs = await loadAllHistoricalMessages(s.id);
          const u = foldMessages(msgs, buckets, cost);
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

export default app;