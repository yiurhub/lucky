// Shared types, constants, formatters, and range resolution for the usage
// panel. The orchestrator (../usage-panel.tsx) and each section read from
// here so the server's aggregate shape, the theme colours, and the
// token/cost/percent formatters stay in lockstep across sections.

export interface DailyBucket {
  date: string;
  messages: number;
  tokens: number;
  /** FRESH input — 输入·未命中 (input − cacheRead − cacheWrite). */
  inputTokens: number;
  /** Generated output tokens. */
  outputTokens: number;
  /** 输入·命中 — input served from cache. */
  cacheRead: number;
  /** 缓存写入 — input written to cache. */
  cacheWrite: number;
  reasoningTokens: number;
  /** cacheRead / (fresh + cacheRead + cacheWrite) — 0..1. */
  cacheHitRate: number;
  cost: number;
}
export interface HeatmapCell {
  day: number;
  hour: number;
  count: number;
}
export interface UsageBlock {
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
}
export interface UsageAggregate {
  days: number;
  rangeStart: string;
  rangeEnd: string;
  all: UsageBlock;
  bySession: UsageBlock[];
}

/** 趋势点（≤24h 每小时，否则每天）—— /trends 端点返回。 */
export interface UsageTrendPoint {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

/** #rrggbb → rgba(r,g,b,a). Used to derive alpha tints (area gradient stops,
 *  heatmap ramp) from the theme accent hex. */
export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(0, 0, 0, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Token formatter — renders in M consistently. <1k stays raw, ≥1k
 *  divided by 1M, one decimal below 10M. */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n < 1_000) return String(n);
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/** Integer with locale grouping (cc-switch fmtInt). */
export function fmtInt(n: number, locale = 'en-US'): string {
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat(locale).format(Math.trunc(n));
}

/** USD formatter (cc-switch fmtUsd). */
export function fmtUsd(n: number, digits = 4): string {
  if (!Number.isFinite(n)) return '—';
  return `$${n.toFixed(digits)}`;
}

/** USD formatter: 4 decimals under a cent, 2 once we're past $1.
 *  Only falls back to '—' when the value isn't finite. */
export function fmtCost(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n < 1) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(0)}`;
}

/** Format a 0..1 ratio as a 1-decimal percent. "—" when the
 *  denominator is zero. */
export function fmtPct(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0';
  return `${(ratio * 100).toFixed(1)}%`;
}

/** 解析有限数字（cc-switch parseFiniteNumber）。 */
export function parseFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export type TrendRange = '7' | '30';
export const TREND_TABS: { value: TrendRange; label: string }[] = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
];
export const TREND_RANGE_LABEL: Record<TrendRange, string> = {
  '7': '近 7 天',
  '30': '近 30 天',
};

/** 预设 → startDate/endDate（unix ms），喂趋势/请求日志/统计端点。 */
export function resolveTrendRange(range: TrendRange, nowMs = Date.now()): { startDate: number; endDate: number } {
  const days = range === '7' ? 7 : 30;
  const start = new Date(nowMs);
  start.setDate(start.getDate() - (days - 1));
  start.setHours(0, 0, 0, 0);
  return { startDate: start.getTime(), endDate: nowMs };
}

/** 预设 → aggregate 的 days（后端按本地日桶）。 */
export function daysForRange(range: TrendRange): number {
  return range === '7' ? 7 : 30;
}

/** Heatmap window — week-aligned. Shows HEATMAP_FULL_WEEKS complete
 *  Mon–Sun weeks plus the current week from Monday up to today. */
export const HEATMAP_FULL_WEEKS = 23;
export const HEATMAP_DAYS = (HEATMAP_FULL_WEEKS + 1) * 7;

/** Single owner of the aggregate data for the KPI strip / bar / heatmap. */
export interface UsageFetchHandle {
  block: UsageBlock | null;
  loadError: string | null;
}
