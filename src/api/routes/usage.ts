// Usage — aggregate time-series + heatmap data across sessions.
//
// The live2d settings window's "用量" tab renders two charts:
//   - trend chart: per-day message count + token count for the last
//     N days (default 14). All sessions summed; per-session view
//     available by passing `?session=<id>`.
//   - heatmap: 7×24 grid (day-of-week × hour-of-day) of message
//     counts. Aggregated across all sessions by default; per-session
//     with `?session=<id>`.
//
// Aggregation runs server-side over the LangGraph checkpoint data
// (loadFullMessages) — the renderer never has to fetch every
// session's history and do the math itself.

import { Hono } from "hono";
import { listSessions, getSession, loadFullMessages } from "@/services/sessions.js";
import logger from "@/utils/logger.js";

const log = logger("usage-route");

const app = new Hono();

interface DailyBucket { date: string; messages: number; tokens: number }
interface HeatmapCell { day: number; hour: number; count: number }
interface SessionUsage { id: string; daily: DailyBucket[]; heatmap: HeatmapCell[]; totalMessages: number; totalTokens: number }
interface AggregateUsage { days: number; rangeStart: string; rangeEnd: string; all: SessionUsage; bySession: SessionUsage[] }

const DEFAULT_DAYS = 14;
const DAYS_MAX = 90;

/** Build N daily buckets ending today (inclusive), oldest first.
 *  Dates use the local YYYY-MM-DD format so the renderer's day
 *  grouping matches the user's wall clock. */
function buildDailyBuckets(days: number): { date: string; startMs: number; endMs: number }[] {
  const buckets: { date: string; startMs: number; endMs: number }[] = [];
  const now = new Date();
  // Anchor to the start of today (local) so a message at 23:59 still
  // falls in today's bucket, not yesterday's.
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * 86_400_000;
    const d = new Date(start);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    buckets.push({ date, startMs: start, endMs: start + 86_400_000 });
  }
  return buckets;
}

/** 7×24 zero matrix, indexed [day][hour]. */
function emptyHeatmap(): number[][] {
  return Array.from({ length: 7 }, () => Array(24).fill(0));
}

function buildSessionUsage(messages: Array<{ createdAt: number; tokenCount: number }>, buckets: { date: string; startMs: number; endMs: number }[]): SessionUsage {
  const daily: DailyBucket[] = buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0 }));
  const heat = emptyHeatmap();
  let totalMessages = 0;
  let totalTokens = 0;
  for (const m of messages) {
    if (typeof m.createdAt !== "number" || !Number.isFinite(m.createdAt)) continue;
    totalMessages++;
    totalTokens += m.tokenCount;
    // Daily bucket — linear scan is fine for ≤90 buckets.
    for (let i = 0; i < buckets.length; i++) {
      if (m.createdAt >= buckets[i].startMs && m.createdAt < buckets[i].endMs) {
        daily[i].messages++;
        daily[i].tokens += m.tokenCount;
        break;
      }
    }
    // Heatmap cell.
    const d = new Date(m.createdAt);
    heat[d.getDay()][d.getHours()]++;
  }
  const cells: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) cells.push({ day, hour, count: heat[day][hour] });
  }
  return { id: "", daily, heatmap: cells, totalMessages, totalTokens };
}

function sumUsage(parts: SessionUsage[], id: string): SessionUsage {
  // Start from the first part's shape (daily buckets) so the result
  // carries the same date axis. We re-zero and accumulate.
  const daily: DailyBucket[] = parts[0]?.daily.map((b) => ({ date: b.date, messages: 0, tokens: 0 })) ?? [];
  const heat = emptyHeatmap();
  let totalMessages = 0;
  let totalTokens = 0;
  for (const p of parts) {
    for (let i = 0; i < daily.length; i++) {
      daily[i].messages += p.daily[i]?.messages ?? 0;
      daily[i].tokens += p.daily[i]?.tokens ?? 0;
    }
    for (const cell of p.heatmap) heat[cell.day][cell.hour] += cell.count;
    totalMessages += p.totalMessages;
    totalTokens += p.totalTokens;
  }
  const heatmap: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) {
    if (heat[day][hour] > 0) heatmap.push({ day, hour, count: heat[day][hour] });
  }
  return { id, daily, heatmap, totalMessages, totalTokens };
}

app.get("/aggregate", async (c) => {
  const days = Math.min(DAYS_MAX, Math.max(1, Number(c.req.query("days") ?? DEFAULT_DAYS)));
  const sessionFilter = c.req.query("session");
  const buckets = buildDailyBuckets(days);
  const all = listSessions();
  const targets = sessionFilter ? all.filter((s) => s.id === sessionFilter) : all;

  // Per-session aggregation. We load each session's messages in
  // parallel — loadFullMessages is read-only over the checkpoint
  // and concurrent calls don't interfere.
  const parts: SessionUsage[] = await Promise.all(
    targets.map(async (s) => {
      try {
        const msgs = await loadFullMessages(s.id);
        const u = buildSessionUsage(msgs, buckets);
        return { ...u, id: s.id };
      } catch (e) {
        log.warn({ sessionId: s.id, err: (e as Error).message }, "aggregate: skip session");
        return { id: s.id, daily: buckets.map((b) => ({ date: b.date, messages: 0, tokens: 0 })), heatmap: [], totalMessages: 0, totalTokens: 0 };
      }
    }),
  );

  const allUsage = sumUsage(parts, "all");
  const rangeStart = buckets[0]?.date ?? "";
  const rangeEnd = buckets[buckets.length - 1]?.date ?? "";
  const body: AggregateUsage = {
    days,
    rangeStart,
    rangeEnd,
    all: allUsage,
    bySession: parts,
  };
  return c.json(body);
});

export default app;
