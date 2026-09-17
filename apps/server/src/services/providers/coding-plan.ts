/** Coding-plan (Token Plan / 编程套餐) quota query — 1:1 port of cc-switch's
 *  `src-tauri/src/services/coding_plan.rs`. Seven providers, each queried over
 *  its own endpoint and shape; the provider is picked from the configured
 *  `baseUrl` (cc-switch's `detect_provider` substring rules), except Zhipu Team
 *  whose base URL is identical to the personal plan and must be named explicitly.
 *
 *  Transient failures (network, timeout, body-read interruption) throw and the
 *  route surfaces them as an error; deterministic failures (missing credentials,
 *  unknown host, auth rejection, non-2xx, business error) come back as a
 *  `success: false` result carrying its own message. */
import { createHash, createHmac } from 'node:crypto';
import { TEMPLATE_TYPES, type UsageScript } from '@/config/schemas.js';

export type CredentialStatus = 'valid' | 'expired' | 'not_found';

/** One rate-limit window. `utilization` is used-percent (0-100). */
export interface QuotaTier {
  name: string;
  utilization: number;
  resetsAt: string | null;
  usedValueUsd?: number | null;
  maxValueUsd?: number | null;
}

export interface SubscriptionQuota {
  tool: string;
  credentialStatus: CredentialStatus;
  credentialMessage: string | null;
  success: boolean;
  tiers: QuotaTier[];
  extraUsage: null;
  error: string | null;
  queriedAt: number | null;
}

/** Credentials a coding-plan query needs; all but the first two are optional
 *  and only read by the provider that asks for them. */
export interface CodingPlanCredentials {
  baseUrl: string;
  apiKey: string;
  codingPlanProvider?: string | undefined;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
  teamOrganizationId?: string | undefined;
  teamProjectId?: string | undefined;
}

const TIER_FIVE_HOUR = 'five_hour';
const TIER_WEEKLY_LIMIT = 'weekly_limit';
const TIER_MONTHLY = 'monthly';
const TIMEOUT_MS = 15_000;
const TOOL = 'coding_plan';

type CodingPlanProvider =
  'kimi' | 'zhipu' | 'zhipu_en' | 'minimax_cn' | 'minimax_en' | 'zenmux' | 'volcengine' | 'opencode_go';

/** Map the configured base URL to a provider. Mirrors cc-switch's ordered
 *  substring scan; Zhipu Team is unreachable here by design. */
export function detectCodingPlanProvider(baseUrl: string): CodingPlanProvider | null {
  const url = baseUrl.toLowerCase();
  if (url.includes('api.kimi.com/coding')) return 'kimi';
  if (url.includes('bigmodel.cn')) return 'zhipu';
  if (url.includes('api.z.ai')) return 'zhipu_en';
  if (url.includes('api.minimaxi.com')) return 'minimax_cn';
  if (url.includes('api.minimax.io')) return 'minimax_en';
  if (url.includes('zenmux')) return 'zenmux';
  if (url.includes('opencode.ai/zen/go')) return 'opencode_go';
  // Agent Plan (/api/plan) and Coding Plan (/api/coding) only; pay-as-you-go
  // DouBaoSeed traffic on /api/v3 and /api/compatible has no plan quota.
  if (url.includes('volces.com/api/plan') || url.includes('volces.com/api/coding')) return 'volcengine';
  return null;
}

// ── shared parsing helpers ─────────────────────────────────

function nowMillis(): number {
  return Date.now();
}

function millisToIso8601(ms: number): string | null {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Reset time as ISO 8601, accepting either an ISO string or a second/milli
 *  epoch. Non-positive epoch values (no active window) yield null. */
function extractResetTime(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return millisToIso8601(value < 1e12 ? value * 1000 : value);
}

/** Number-or-numeric-string reader; an empty or non-numeric string is absent,
 *  not zero. */
function parseF64(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function tier(name: string, utilization: number, resetsAt: string | null): QuotaTier {
  return { name, utilization, resetsAt, usedValueUsd: null, maxValueUsd: null };
}

function usedPercent(limit: number, remaining: number): number {
  const used = Math.max(limit - remaining, 0);
  return limit > 0 ? (used / limit) * 100 : 0;
}

// ── result builders ────────────────────────────────────────

function makeError(error: string): SubscriptionQuota {
  return {
    tool: TOOL,
    credentialStatus: 'valid',
    credentialMessage: null,
    success: false,
    tiers: [],
    extraUsage: null,
    error,
    queriedAt: nowMillis(),
  };
}

/** The endpoint rejected the credential. `detail` is the provider-specific
 *  explanation — a bare HTTP status for the Bearer providers, a gateway error
 *  code plus the AK/SK hint for Volcengine. */
function authError(detail: string): SubscriptionQuota {
  return {
    tool: TOOL,
    credentialStatus: 'expired',
    credentialMessage: 'Invalid API key',
    success: false,
    tiers: [],
    extraUsage: null,
    error: detail,
    queriedAt: nowMillis(),
  };
}

function authErrorStatus(status: number): SubscriptionQuota {
  return authError(`Authentication failed (HTTP ${status})`);
}

function success(tiers: QuotaTier[], credentialMessage: string | null = null): SubscriptionQuota {
  return {
    tool: TOOL,
    credentialStatus: 'valid',
    credentialMessage,
    success: true,
    tiers,
    extraUsage: null,
    error: null,
    queriedAt: nowMillis(),
  };
}

/** Missing credentials or an unrecognised host — reported without a query. */
function notFound(error: string): SubscriptionQuota {
  return {
    tool: TOOL,
    credentialStatus: 'not_found',
    credentialMessage: null,
    success: false,
    tiers: [],
    extraUsage: null,
    error,
    queriedAt: null,
  };
}

// ── HTTP ───────────────────────────────────────────────────

interface HttpResult {
  status: number;
  /** Parsed body, or undefined when the body was not valid JSON. */
  body: unknown;
  text: string;
  parseError?: string;
}

/** Fetch a JSON endpoint. A transport failure, timeout or interrupted body read
 *  throws (transient); non-2xx and unparseable bodies are returned so the
 *  caller decides whether they are fatal. */
async function getJson(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<HttpResult> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { headers, signal: composed });
    text = await res.text();
  } catch (e) {
    throw new Error(`Network error: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  try {
    return { status: res.status, body: JSON.parse(text), text };
  } catch (e) {
    return { status: res.status, body: undefined, text, parseError: e instanceof Error ? e.message : String(e) };
  }
}

/** Run one Bearer-key query: reject auth, surface non-2xx, then parse. */
async function withBearer(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  parse: (body: unknown) => SubscriptionQuota
): Promise<SubscriptionQuota> {
  const res = await getJson(url, headers, signal);
  if (res.status === 401 || res.status === 403) return authErrorStatus(res.status);
  if (res.status < 200 || res.status >= 300) {
    return makeError(`API error (HTTP ${res.status}): ${res.text}`);
  }
  if (res.body === undefined) {
    return makeError(`Failed to parse response: ${res.parseError ?? 'invalid JSON'}`);
  }
  return parse(res.body);
}

// ── Kimi For Coding ────────────────────────────────────────

/** `limits[].detail` carries the rolling 5-hour window, `usage` the weekly
 *  one; both arrive as limit/remaining pairs. */
export function parseKimiTiers(body: unknown): QuotaTier[] {
  const tiers: QuotaTier[] = [];
  const root = record(body);
  if (!root) return tiers;

  for (const item of asArray(root.limits)) {
    const detail = record(record(item)?.detail);
    if (!detail) continue;
    const limit = parseF64(detail.limit) ?? 1;
    const remaining = parseF64(detail.remaining) ?? 0;
    tiers.push(tier(TIER_FIVE_HOUR, usedPercent(limit, remaining), extractResetTime(detail.resetTime)));
  }

  const usage = record(root.usage);
  if (usage) {
    const limit = parseF64(usage.limit) ?? 1;
    const remaining = parseF64(usage.remaining) ?? 0;
    tiers.push(tier(TIER_WEEKLY_LIMIT, usedPercent(limit, remaining), extractResetTime(usage.resetTime)));
  }
  return tiers;
}

function queryKimi(apiKey: string, signal?: AbortSignal): Promise<SubscriptionQuota> {
  return withBearer(
    'https://api.kimi.com/coding/v1/usages',
    { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal,
    (body) => success(parseKimiTiers(body))
  );
}

// ── Zhipu GLM ──────────────────────────────────────────────

/** `unit` alone identifies the window (3 = 5-hour, 6 = weekly). Neither value
 *  of `number` is anchored: both 7 and 1 have been observed for the weekly
 *  window. */
function classifyZhipuWindow(item: Record<string, unknown>): 'five_hour' | 'weekly' | null {
  const unit = item.unit;
  if (unit === 3) return 'five_hour';
  if (unit === 6) return 'weekly';
  return null;
}

/** Split `data.limits[]` into the 5-hour and weekly slots.
 *
 *  The explicit `unit` field wins — ordering by `nextResetTime` gets the two
 *  buckets backwards near the end of a cycle, when the weekly window resets
 *  before the 5-hour one. Entries without a recognised `unit` fall back to a
 *  heuristic: the one lacking `nextResetTime` takes the 5-hour slot (an idle
 *  5-hour window may carry no reset), the rest fill the remaining slots by
 *  ascending reset time. Older plans return a single entry and degrade to a
 *  lone 5-hour tier. */
export function parseZhipuTokenTiers(data: unknown): QuotaTier[] {
  const root = record(data);
  if (!root) return [];
  type Entry = { resetMs: number | undefined; percentage: number; resetIso: string | null };
  let fiveHour: Entry | undefined;
  let weekly: Entry | undefined;
  const unclassified: Entry[] = [];

  for (const item of asArray(root.limits)) {
    const row = record(item);
    if (!row) continue;
    const type = typeof row.type === 'string' ? row.type.toLowerCase() : '';
    if (type !== 'tokens_limit' && type !== 'credit_limit') continue;
    const resetMs = typeof row.nextResetTime === 'number' ? row.nextResetTime : undefined;
    const entry: Entry = {
      resetMs,
      percentage: parseF64(row.percentage) ?? 0,
      resetIso: resetMs === undefined ? null : millisToIso8601(resetMs),
    };
    switch (classifyZhipuWindow(row)) {
      case 'five_hour':
        if (!fiveHour) fiveHour = entry;
        else unclassified.push(entry);
        break;
      case 'weekly':
        if (!weekly) weekly = entry;
        else unclassified.push(entry);
        break;
      default:
        unclassified.push(entry);
    }
  }

  unclassified.sort((a, b) => (a.resetMs ?? -Infinity) - (b.resetMs ?? -Infinity));
  for (const entry of unclassified) {
    if (!fiveHour) fiveHour = entry;
    else if (!weekly) weekly = entry;
  }

  const tiers: QuotaTier[] = [];
  if (fiveHour) tiers.push(tier(TIER_FIVE_HOUR, fiveHour.percentage, fiveHour.resetIso));
  if (weekly) tiers.push(tier(TIER_WEEKLY_LIMIT, weekly.percentage, weekly.resetIso));
  return tiers;
}

/** Personal and team plans share one response shape. */
function zhipuQuotaFromBody(body: unknown): SubscriptionQuota {
  const root = record(body);
  if (!root) return makeError("Missing 'data' field in response");
  if (root.success === false) {
    const msg = typeof root.msg === 'string' ? root.msg : 'Unknown error';
    return makeError(`API error: ${msg}`);
  }
  const data = record(root.data);
  if (!data) return makeError("Missing 'data' field in response");
  const level = typeof data.level === 'string' ? data.level : null;
  return success(parseZhipuTokenTiers(data), level);
}

/** The quota endpoint lives on the same host as the coding endpoint, so it is
 *  routed by base URL — no cross-host fallback. */
function zhipuQuotaBase(baseUrl: string): string {
  return baseUrl.toLowerCase().includes('bigmodel.cn') ? 'https://open.bigmodel.cn' : 'https://api.z.ai';
}

async function queryZhipu(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<SubscriptionQuota> {
  return withBearer(
    `${zhipuQuotaBase(baseUrl)}/api/monitor/usage/quota/limit`,
    {
      // Zhipu takes the raw key here — no Bearer prefix.
      Authorization: apiKey,
      'Content-Type': 'application/json',
      'Accept-Language': 'en-US,en',
    },
    signal,
    zhipuQuotaFromBody
  );
}

// ── Zhipu Team Plan ────────────────────────────────────────

/** Team plans exist only on the China site. Same path and response shape as the
 *  personal plan, distinguished by `?type=2` plus the organization/project
 *  headers. */
async function queryZhipuTeam(
  apiKey: string,
  organizationId: string,
  projectId: string,
  signal?: AbortSignal
): Promise<SubscriptionQuota> {
  return withBearer(
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2',
    {
      Authorization: apiKey,
      'bigmodel-organization': organizationId,
      'bigmodel-project': projectId,
      'Content-Type': 'application/json',
      'Accept-Language': 'en-US,en',
    },
    signal,
    zhipuQuotaFromBody
  );
}

// ── MiniMax ────────────────────────────────────────────────

/** `current_*_remaining_percent` is remaining, inverted to used here. Only the
 *  `general` entry is the coding plan; the weekly bucket is gated on
 *  `current_weekly_status === 1` because plans without a weekly limit report
 *  status 3 with a constant 100% remaining. */
export function parseMinimaxTiers(body: unknown): QuotaTier[] {
  const tiers: QuotaTier[] = [];
  const item = asArray(record(body)?.model_remains)
    .map(record)
    .find((m) => m?.model_name === 'general');
  if (!item) return tiers;

  const interval = parseF64(item.current_interval_remaining_percent);
  if (interval !== undefined) {
    const reset = typeof item.end_time === 'number' ? millisToIso8601(item.end_time) : null;
    tiers.push(tier(TIER_FIVE_HOUR, 100 - interval, reset));
  }
  if (item.current_weekly_status === 1) {
    const weekly = parseF64(item.current_weekly_remaining_percent);
    if (weekly !== undefined) {
      const reset = typeof item.weekly_end_time === 'number' ? millisToIso8601(item.weekly_end_time) : null;
      tiers.push(tier(TIER_WEEKLY_LIMIT, 100 - weekly, reset));
    }
  }
  return tiers;
}

async function queryMinimax(apiKey: string, isCn: boolean, signal?: AbortSignal): Promise<SubscriptionQuota> {
  const url = `https://${isCn ? 'api.minimaxi.com' : 'api.minimax.io'}/v1/api/openplatform/coding_plan/remains`;
  return withBearer(url, { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, signal, (body) => {
    const base = record(record(body)?.base_resp);
    if (base) {
      const code = parseF64(base.status_code) ?? -1;
      if (code !== 0) {
        const msg = typeof base.status_msg === 'string' ? base.status_msg : 'Unknown error';
        return makeError(`API error (code ${code}): ${msg}`);
      }
    }
    return success(parseMinimaxTiers(body));
  });
}

// ── ZenMux ─────────────────────────────────────────────────

/** ZenMux is queried at the configured base URL itself, and reports plan tier
 *  and account status alongside the two window quotas. */
async function queryZenmux(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<SubscriptionQuota> {
  return withBearer(baseUrl, { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, signal, (body) => {
    const root = record(body);
    if (root?.success !== true) {
      const msg = typeof root?.message === 'string' ? root.message : 'Unknown error';
      return makeError(`API error: ${msg}`);
    }
    const data = record(root.data);
    if (!data) return makeError("Missing 'data' field in response");

    const tiers: QuotaTier[] = [];
    for (const [key, name] of [
      ['quota_5_hour', TIER_FIVE_HOUR],
      ['quota_7_day', TIER_WEEKLY_LIMIT],
    ] as const) {
      const win = record(data[key]);
      if (!win) continue;
      tiers.push({
        name,
        utilization: (parseF64(win.usage_percentage) ?? 0) * 100,
        resetsAt: typeof win.resets_at === 'string' ? win.resets_at : null,
        usedValueUsd: parseF64(win.used_value_usd) ?? null,
        maxValueUsd: parseF64(win.max_value_usd) ?? null,
      });
    }

    const planTier = record(data.plan)?.tier;
    const accountStatus = typeof data.account_status === 'string' ? data.account_status : '';
    const planInfo = typeof planTier === 'string' && planTier !== '' ? `${planTier} (${accountStatus})` : null;
    return success(tiers, planInfo);
  });
}

// ── OpenCode Go ────────────────────────────────────────────

/** Three windows, used-percent only. Parsed per window so one unrecognised
 *  entry doesn't sink the rest. At 0% the upstream `resetsAt` is a
 *  now-plus-window placeholder for an already-expired window, so it is dropped
 *  rather than shown as a countdown. */
export function parseOpencodeGoTiers(body: unknown): QuotaTier[] {
  const usage = record(record(body)?.usage);
  if (!usage) return [];
  const tiers: QuotaTier[] = [];
  for (const [key, name] of [
    ['rolling', TIER_FIVE_HOUR],
    ['weekly', TIER_WEEKLY_LIMIT],
    ['monthly', TIER_MONTHLY],
  ] as const) {
    const win = record(usage[key]);
    if (!win) continue;
    const percent = parseF64(win.percent);
    if (percent === undefined) continue;
    tiers.push(tier(name, percent, percent > 0 ? extractResetTime(win.resetsAt) : null));
  }
  return tiers;
}

async function queryOpencodeGo(apiKey: string, signal?: AbortSignal): Promise<SubscriptionQuota> {
  // The usage endpoint takes `Authorization: Bearer` only — the inference side
  // accepts x-api-key instead, and the two are not interchangeable.
  const res = await getJson(
    'https://opencode.ai/zen/go/v1/usage',
    { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal
  );
  if (res.status === 401) return authErrorStatus(res.status);
  // 403 is an entitlement error: the key is valid (Zen and Go share one
  // workspace key) but the workspace has no Go subscription.
  if (res.status === 403) {
    return makeError('API key is valid but has no OpenCode Go subscription (HTTP 403)');
  }
  if (res.status < 200 || res.status >= 300) {
    return makeError(`API error (HTTP ${res.status}): ${res.text}`);
  }
  if (res.body === undefined) {
    return makeError(`Failed to parse response: ${res.parseError ?? 'invalid JSON'}`);
  }
  const tiers = parseOpencodeGoTiers(res.body);
  // No window parsed at all means the response shape moved — an undocumented
  // endpoint, so fail loudly instead of rendering an empty card.
  if (tiers.length === 0) return makeError('Unexpected usage response shape');
  return success(tiers);
}

// ── Volcengine Agent Plan / Coding Plan ────────────────────
//
// Unlike the Bearer-key providers this one is a control-plane OpenAPI call
// signed with the account's AccessKey ID/Secret (the inference key is rejected
// at the gateway), so the user supplies a second credential pair. Both plans
// share that pair and the same gateway, so an auth failure stops the probe.

const VOLC_HOST = 'open.volcengineapi.com';
const VOLC_VERSION = '2024-01-01';
const VOLC_DEFAULT_REGION = 'cn-beijing';
const VOLC_SERVICE = 'ark';
const VOLC_CONTENT_TYPE = 'application/json; charset=utf-8';
/** Fixed order — Volcengine's SigV4 variant does not sort these. */
const VOLC_SIGNED_HEADERS = 'host;x-date;x-content-sha256;content-type';
const VOLC_AKSK_HINT =
  'Check the AccessKey ID / Secret are correct and the account has Ark usage-query (OpenAPI) permission.';

/** Control-plane region, taken from the data-plane host
 *  (`ark.cn-beijing.volces.com` → `cn-beijing`). The gateway host itself never
 *  varies with the base URL. */
export function volcengineRegion(baseUrl: string): string {
  const host = baseUrl.split('://').pop()?.split('/')[0] ?? '';
  return host.split('.').find((p) => p.startsWith('cn-') || p.startsWith('ap-')) ?? VOLC_DEFAULT_REGION;
}

const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hmacSha256 = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data).digest();

/** RFC3986 percent-encoding over everything outside the unreserved set. */
function uriEncode(input: string): string {
  let out = '';
  for (const byte of Buffer.from(input, 'utf8')) {
    if (
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x5f ||
      byte === 0x2e ||
      byte === 0x7e
    ) {
      out += String.fromCharCode(byte);
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/** Canonical query string, used verbatim for both the signature and the request
 *  URL so the two can never drift apart. */
export function volcengineCanonicalQuery(action: string, region: string): string {
  return [
    ['Action', action],
    ['Region', region],
    ['Version', VOLC_VERSION],
  ]
    .sort((a, b) => (a[0] as string).localeCompare(b[0] as string))
    .map(([k, v]) => `${uriEncode(k as string)}=${uriEncode(v as string)}`)
    .join('&');
}

/** Build the `Authorization` header plus the `X-Date` / `X-Content-Sha256` it
 *  commits to. Three deviations from standard SigV4, each fatal if normalised:
 *  an unsorted canonical-header list, the `HMAC-SHA256` algorithm string
 *  without its `AWS4` prefix, and a credential scope ending in `request`. */
export function volcengineSign(
  accessKeyId: string,
  secretAccessKey: string,
  region: string,
  canonicalQuery: string,
  body: Buffer,
  now: Date
): { authorization: string; xDate: string; xContentSha256: string } {
  const xDate = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const shortDate = xDate.slice(0, 8);
  const xContentSha256 = sha256Hex(body);

  const canonicalHeaders = `host:${VOLC_HOST}\nx-date:${xDate}\nx-content-sha256:${xContentSha256}\ncontent-type:${VOLC_CONTENT_TYPE}\n`;
  const canonicalRequest = `POST\n/\n${canonicalQuery}\n${canonicalHeaders}\n${VOLC_SIGNED_HEADERS}\n${xContentSha256}`;

  const credentialScope = `${shortDate}/${region}/${VOLC_SERVICE}/request`;
  const stringToSign = `HMAC-SHA256\n${xDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const kDate = hmacSha256(secretAccessKey, shortDate);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, VOLC_SERVICE);
  const kSigning = hmacSha256(kService, 'request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  return {
    authorization: `HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${VOLC_SIGNED_HEADERS}, Signature=${signature}`,
    xDate,
    xContentSha256,
  };
}

/** `ResponseMetadata.Error` or a top-level `Error`, as `[code, message]`. */
export function volcengineResponseError(body: unknown): [string, string] | undefined {
  const root = record(body);
  if (!root) return undefined;
  const err = record(record(root.ResponseMetadata)?.Error) ?? record(root.Error);
  if (!err) return undefined;
  const code = typeof err.Code === 'string' ? err.Code : '';
  const msg = typeof err.Message === 'string' ? err.Message : '';
  return code === '' && msg === '' ? undefined : [code, msg];
}

/** Whether a gateway error code is an auth/credential rejection — those stop
 *  the probe instead of falling through to the other plan. */
export function volcengineIsAuthErrorCode(code: string): boolean {
  const c = code.toLowerCase();
  return ['auth', 'signature', 'accessdenied', 'denied', 'unauthorized', 'forbidden', 'credential', 'token'].some((s) =>
    c.includes(s)
  );
}

/** Outcome of one OpenAPI call. `Auth` and `Soft` are values so the caller can
 *  keep probing; `Transient` throws because the sibling call would fail alike. */
type VolcCall = { kind: 'body'; body: unknown } | { kind: 'auth'; detail: string } | { kind: 'soft'; detail: string };

async function volcengineOpenApiCall(
  region: string,
  accessKeyId: string,
  secretAccessKey: string,
  action: string,
  signal?: AbortSignal
): Promise<VolcCall> {
  const canonicalQuery = volcengineCanonicalQuery(action, region);
  const url = `https://${VOLC_HOST}/?${canonicalQuery}`;
  const body = Buffer.alloc(0);
  const { authorization, xDate, xContentSha256 } = volcengineSign(
    accessKeyId,
    secretAccessKey,
    region,
    canonicalQuery,
    body,
    new Date()
  );

  const res = await getJson(
    url,
    {
      'X-Date': xDate,
      'X-Content-Sha256': xContentSha256,
      'Content-Type': VOLC_CONTENT_TYPE,
      Authorization: authorization,
    },
    signal
  );

  if (res.status === 401 || res.status === 403) {
    return { kind: 'auth', detail: `Authentication failed (HTTP ${res.status}). ${VOLC_AKSK_HINT}` };
  }
  // Signature and credential errors come back as 4xx (usually 400) with the
  // same error envelope as a 200, so the envelope is parsed here too — a
  // rejected inference key then still reads as a credential problem.
  if (res.status < 200 || res.status >= 300) {
    const err = volcengineResponseError(res.body);
    if (err) {
      const [code, msg] = err;
      if (volcengineIsAuthErrorCode(code)) {
        return {
          kind: 'auth',
          detail: `Authentication failed (HTTP ${res.status}, ${code}): ${msg}. ${VOLC_AKSK_HINT}`,
        };
      }
      return { kind: 'soft', detail: `API error (HTTP ${res.status}, ${code}): ${msg}` };
    }
    return { kind: 'soft', detail: `API error (HTTP ${res.status}): ${res.text}` };
  }
  if (res.body === undefined) {
    return { kind: 'soft', detail: `Failed to parse response: ${res.parseError ?? 'invalid JSON'}` };
  }

  // Business errors ride a 200 with the envelope still populated.
  const err = volcengineResponseError(res.body);
  if (err) {
    const [code, msg] = err;
    if (volcengineIsAuthErrorCode(code)) {
      return { kind: 'auth', detail: `Authentication failed (${code}): ${msg}. ${VOLC_AKSK_HINT}` };
    }
    return { kind: 'soft', detail: `API error (${code}): ${msg}` };
  }
  return { kind: 'body', body: res.body };
}

/** Agent Plan returns absolute Quota/Used per window. `AFPDaily` is skipped —
 *  the official console hides it, since its Quota is a legacy default above the
 *  weekly cap rather than a real limit. A non-positive Quota means the window
 *  is not subscribed, which is also how "authenticated but no Agent Plan" is
 *  detected so the caller can fall through to Coding Plan. */
export function parseAfpTiers(result: unknown): QuotaTier[] {
  const root = record(result);
  if (!root) return [];
  const tiers: QuotaTier[] = [];
  for (const [key, name] of [
    ['AFPFiveHour', TIER_FIVE_HOUR],
    ['AFPWeekly', TIER_WEEKLY_LIMIT],
    ['AFPMonthly', TIER_MONTHLY],
  ] as const) {
    const win = record(root[key]);
    if (!win) continue;
    const quota = parseF64(win.Quota) ?? 0;
    if (quota <= 0) continue;
    const used = parseF64(win.Used) ?? 0;
    tiers.push(tier(name, (used / quota) * 100, extractResetTime(win.ResetTime)));
  }
  return tiers;
}

function volcengineCodingWindow(label: string): string | undefined {
  switch (label.toLowerCase()) {
    case 'session':
    case '5h':
    case 'fivehour':
    case 'five_hour':
    case 'rolling_5h':
      return TIER_FIVE_HOUR;
    case 'weekly':
    case 'week':
    case '7d':
      return TIER_WEEKLY_LIMIT;
    case 'monthly':
    case 'month':
      return TIER_MONTHLY;
    default:
      return undefined;
  }
}

/** Coding Plan returns used percentages and second-granularity resets, under
 *  field names the vendor documents nowhere — the entry array and the window
 *  label are both matched loosely and unmatched entries are skipped. */
export function parseCodingPlanTiers(result: unknown): QuotaTier[] {
  const root = record(result);
  if (!root) return [];
  const arr = [root.QuotaUsage, root.Usages, root.Details].find(Array.isArray);
  if (!arr) return [];
  const tiers: QuotaTier[] = [];
  for (const item of arr as unknown[]) {
    const row = record(item);
    if (!row) continue;
    const label = ['Level', 'Type', 'Period', 'Label', 'Window']
      .map((k) => row[k])
      .find((v): v is string => typeof v === 'string');
    const name = volcengineCodingWindow(label ?? '');
    if (!name) continue;
    const utilization = parseF64(row.Percent) ?? parseF64(row.UsedPercent) ?? parseF64(row.UsagePercent) ?? 0;
    tiers.push(tier(name, utilization, extractResetTime(row.ResetTime ?? row.ResetTimestamp)));
  }
  return tiers;
}

async function queryVolcengine(
  baseUrl: string,
  accessKeyId: string,
  secretAccessKey: string,
  signal?: AbortSignal
): Promise<SubscriptionQuota> {
  const region = volcengineRegion(baseUrl);
  const softErrors: string[] = [];
  // 2xx with no error envelope but no parsable quota either — the raw response
  // is truncated into the message to tell "not subscribed" apart from a
  // guessed-wrong field name.
  const emptyResponses: string[] = [];
  const summarize = (action: string, body: unknown): string => `${action}=${JSON.stringify(body).slice(0, 700)}`;

  const afp = await volcengineOpenApiCall(region, accessKeyId, secretAccessKey, 'GetAFPUsage', signal);
  if (afp.kind === 'auth') return authError(afp.detail);
  if (afp.kind === 'soft') softErrors.push(`GetAFPUsage: ${afp.detail}`);
  else {
    const result = record(afp.body)?.Result ?? afp.body;
    const tiers = parseAfpTiers(result);
    if (tiers.length > 0) {
      const planType = record(result)?.PlanType;
      const plan = typeof planType === 'string' && planType.trim() !== '' ? `Agent Plan ${planType.trim()}` : null;
      return success(tiers, plan);
    }
    emptyResponses.push(summarize('GetAFPUsage', afp.body));
  }

  const coding = await volcengineOpenApiCall(region, accessKeyId, secretAccessKey, 'GetCodingPlanUsage', signal);
  if (coding.kind === 'auth') return authError(coding.detail);
  if (coding.kind === 'soft') softErrors.push(`GetCodingPlanUsage: ${coding.detail}`);
  else {
    const result = record(coding.body)?.Result ?? coding.body;
    const tiers = parseCodingPlanTiers(result);
    if (tiers.length > 0) return success(tiers, 'Coding Plan');
    emptyResponses.push(summarize('GetCodingPlanUsage', coding.body));
  }

  if (softErrors.length > 0) return makeError(softErrors.join('; '));
  if (emptyResponses.length > 0) {
    return makeError(`No active subscription found (signature OK). Raw: ${emptyResponses.join(' || ')}`);
  }
  return makeError('No active Agent Plan or Coding Plan subscription found for this credential');
}

// ── entry point ────────────────────────────────────────────

/** cc-switch's `codingPlanProvider` ids, which are coarser than the detected
 *  ones above: MiniMax and Zhipu collapse to one id each because the CN/EN
 *  split is read off the base URL at query time. */
const CONFIG_ID: Record<CodingPlanProvider, UsageScript['codingPlanProvider']> = {
  kimi: 'kimi',
  zhipu: 'zhipu',
  zhipu_en: 'zhipu',
  minimax_cn: 'minimax',
  minimax_en: 'minimax',
  zenmux: 'zenmux',
  volcengine: 'volcengine',
  opencode_go: 'opencode_go',
};

/** Usage config to seed on a provider whose base URL is a known coding plan, so
 *  a freshly added row queries without setup. Undefined when the host is not a
 *  coding plan — callers leave the provider untouched. Zhipu Team is never
 *  seeded: it is indistinguishable from the personal plan by URL alone. */
export function codingPlanUsageFor(baseUrl: string): { usage_script: UsageScript } | undefined {
  const detected = detectCodingPlanProvider(baseUrl);
  if (!detected) return undefined;
  // `code` stays empty and the template is named: the dispatcher answers this one
  // with the native coding-plan query instead of running a script.
  return {
    usage_script: {
      enabled: true,
      templateType: TEMPLATE_TYPES.TOKEN_PLAN,
      code: '',
      codingPlanProvider: CONFIG_ID[detected],
    },
  };
}

/** Query the coding-plan quota for one provider. Throws only on transient
 *  transport failures, so the caller can retry and keep the last good value. */
export async function getCodingPlanQuota(
  creds: CodingPlanCredentials,
  signal?: AbortSignal
): Promise<SubscriptionQuota> {
  if (creds.codingPlanProvider?.toLowerCase() === 'zhipu_team') {
    const organizationId = creds.teamOrganizationId?.trim() ?? '';
    const projectId = creds.teamProjectId?.trim() ?? '';
    if (creds.apiKey.trim() === '' || organizationId === '' || projectId === '') {
      return notFound('Zhipu team plan needs the API key + organization ID + project ID');
    }
    return queryZhipuTeam(creds.apiKey, organizationId, projectId, signal);
  }

  const provider = detectCodingPlanProvider(creds.baseUrl);
  if (!provider) return notFound('Unknown coding plan provider');

  if (provider === 'volcengine') {
    const accessKeyId = creds.accessKeyId?.trim() ?? '';
    const secretAccessKey = creds.secretAccessKey?.trim() ?? '';
    if (accessKeyId === '' || secretAccessKey === '') {
      return notFound('Volcengine usage query needs the account AccessKey ID + Secret (not the inference API key)');
    }
    return queryVolcengine(creds.baseUrl, accessKeyId, secretAccessKey, signal);
  }

  if (creds.apiKey.trim() === '') return notFound('API key is empty');

  switch (provider) {
    case 'kimi':
      return queryKimi(creds.apiKey, signal);
    case 'zhipu':
    case 'zhipu_en':
      return queryZhipu(creds.baseUrl, creds.apiKey, signal);
    case 'minimax_cn':
      return queryMinimax(creds.apiKey, true, signal);
    case 'minimax_en':
      return queryMinimax(creds.apiKey, false, signal);
    case 'zenmux':
      return queryZenmux(creds.baseUrl, creds.apiKey, signal);
    case 'opencode_go':
      return queryOpencodeGo(creds.apiKey, signal);
  }
}
