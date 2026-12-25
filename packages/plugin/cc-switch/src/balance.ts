/** Account-balance query — the query side of cc-switch's `services/balance.rs`,
 *  driven by the provider detection table extracted from the installed
 *  cc-switch app. Each vendor has a fixed endpoint; the provider's base URL
 *  picks which one runs. Credentials are the provider's own, never the script's.
 *
 *  Transient failures (network, timeout, interrupted body read) throw
 *  `UsageTransientError` so the route answers 502 and the client retries and
 *  keeps its last good value; deterministic failures (empty key, unknown host,
 *  auth rejection, non-2xx, unparseable body) come back as `success: false`
 *  carrying their own message. */
import type { UsageData, UsageDetector, UsageResult } from '@lucky/providers/usage-types.js'
import { UsageTransientError } from '@lucky/providers/usage-script.js'
import { detectUsageProvider } from './cc-switch.js'

const TIMEOUT_MS = 15_000

/** Map the provider's base URL to a balance vendor through the extracted
 *  detector table, in its own order. */
export function detectBalanceProvider(baseUrl: string, balances: readonly UsageDetector[]): string | null {
  return detectUsageProvider(balances, baseUrl)?.id ?? null
}

// ── shared helpers ─────────────────────────────────────────

function failure(error: string): UsageResult {
  return { success: false, error }
}

/** cc-switch's `make_auth_error`: the message travels in the row as well, so
 *  the card can show it where the value would be. */
function authError(status: number): UsageResult {
  const message = `Authentication failed (HTTP ${status})`
  return {
    success: false,
    data: [{ planName: null, remaining: null, total: null, used: null, unit: null, isValid: false, invalidMessage: message, extra: null }],
    error: message,
  }
}

/** Success with zero rows is `data: null` (cc-switch's `if data.is_empty()`). */
function success(data: UsageData[]): UsageResult {
  return { success: true, data: data.length === 0 ? undefined : data, error: undefined }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** cc-switch's `parse_f64_field`: a number or a numeric string, else absent.
 *  A blank string is absent (`Number('')` would otherwise read as zero). */
export function parseNumber(obj: Record<string, unknown> | undefined, field: string): number | undefined {
  const value = obj?.[field]
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

// ── DeepSeek ───────────────────────────────────────────────
// GET https://api.deepseek.com/user/balance
// { balance_infos: [{ currency, total_balance, … }], is_available }

export function parseDeepSeekBalance(body: unknown): UsageResult {
  const root = asRecord(body)
  const isAvailable = typeof root?.is_available === 'boolean' ? root.is_available : true
  const infos = Array.isArray(root?.balance_infos) ? root.balance_infos : []
  return success(
    infos.map((info) => {
      const row = asRecord(info)
      const currency = typeof row?.currency === 'string' ? row.currency : 'CNY'
      return {
        planName: currency,
        remaining: parseNumber(row, 'total_balance') ?? null,
        total: null,
        used: null,
        unit: currency,
        isValid: isAvailable,
        invalidMessage: isAvailable ? null : 'Insufficient balance',
        extra: null,
      }
    }),
  )
}

// ── StepFun ────────────────────────────────────────────────
// GET https://api.stepfun.com/v1/accounts — { balance, … }

export function parseStepFunBalance(body: unknown): UsageResult {
  return success([
    {
      planName: 'StepFun',
      remaining: parseNumber(asRecord(body), 'balance') ?? 0,
      total: null,
      used: null,
      unit: 'CNY',
      isValid: true,
      invalidMessage: null,
      extra: null,
    },
  ])
}

// ── SiliconFlow ────────────────────────────────────────────
// GET https://api.siliconflow.{cn,com}/v1/user/info — { data: { totalBalance, … } }

export function parseSiliconFlowBalance(body: unknown, isCn: boolean): UsageResult {
  const data = asRecord(asRecord(body)?.data)
  if (!data) return failure("Missing 'data' field in response")
  return success([
    {
      planName: isCn ? 'SiliconFlow' : 'SiliconFlow (EN)',
      remaining: parseNumber(data, 'totalBalance') ?? 0,
      total: null,
      used: null,
      unit: isCn ? 'CNY' : 'USD',
      isValid: true,
      invalidMessage: null,
      extra: null,
    },
  ])
}

// ── OpenRouter ─────────────────────────────────────────────
// GET https://openrouter.ai/api/v1/credits — { data: { total_credits, total_usage } }

export function parseOpenRouterCredits(body: unknown): UsageResult {
  const root = asRecord(body)
  const data = asRecord(root?.data) ?? root
  const total = parseNumber(data, 'total_credits') ?? 0
  const used = parseNumber(data, 'total_usage') ?? 0
  const remaining = total - used
  return success([
    {
      planName: 'OpenRouter',
      remaining,
      total,
      used,
      unit: 'USD',
      isValid: remaining > 0,
      invalidMessage: remaining <= 0 ? 'No credits remaining' : null,
      extra: null,
    },
  ])
}

// ── Novita AI ──────────────────────────────────────────────
// GET https://api.novita.ai/v3/user/balance — { availableBalance, … }
// Amounts are 0.0001 USD units.

export function parseNovitaBalance(body: unknown): UsageResult {
  const available = (parseNumber(asRecord(body), 'availableBalance') ?? 0) / 10000
  return success([
    {
      planName: 'Novita AI',
      remaining: available,
      total: null,
      used: null,
      unit: 'USD',
      isValid: available > 0,
      invalidMessage: available <= 0 ? 'No balance remaining' : null,
      extra: null,
    },
  ])
}

// ── HTTP ───────────────────────────────────────────────────

interface HttpResult {
  status: number
  /** Parsed body, or undefined when the body was not valid JSON. */
  body: unknown
  text: string
  parseError?: string
}

/** Fetch a JSON endpoint with the key as a Bearer token. A transport failure,
 *  timeout or interrupted body read throws (transient); non-2xx and
 *  unparseable bodies are returned so the caller decides whether they are
 *  fatal. */
async function getJson(url: string, apiKey: string, signal?: AbortSignal): Promise<HttpResult> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout
  let res: Response
  let text: string
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: composed,
    })
    text = await res.text()
  } catch (e) {
    throw new UsageTransientError(`Network error: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
  }
  try {
    return { status: res.status, body: JSON.parse(text), text }
  } catch (e) {
    return { status: res.status, body: undefined, text, parseError: e instanceof Error ? e.message : String(e) }
  }
}

/** Run one keyed query: reject auth, surface non-2xx, then parse. */
async function withKey(
  url: string,
  apiKey: string,
  signal: AbortSignal | undefined,
  parse: (body: unknown) => UsageResult,
): Promise<UsageResult> {
  const res = await getJson(url, apiKey, signal)
  if (res.status === 401 || res.status === 403) return authError(res.status)
  if (res.status < 200 || res.status >= 300) return failure(`API error (HTTP ${res.status}): ${res.text}`)
  if (res.body === undefined) return failure(`Failed to parse response: ${res.parseError ?? 'invalid JSON'}`)
  return parse(res.body)
}

// ── entry ──────────────────────────────────────────────────

/** One ported balance handler per cc-switch vendor id; ids outside this map
 *  are reported as unsupported rather than guessed at. */
type BalanceQuery = (baseUrl: string, apiKey: string, signal?: AbortSignal) => Promise<UsageResult>

const QUERIES: Record<string, BalanceQuery> = {
  deepseek: (_baseUrl, apiKey, signal) => withKey('https://api.deepseek.com/user/balance', apiKey, signal, parseDeepSeekBalance),
  stepfun: (_baseUrl, apiKey, signal) => withKey('https://api.stepfun.com/v1/accounts', apiKey, signal, parseStepFunBalance),
  siliconflow: (baseUrl, apiKey, signal) => {
    const isCn = baseUrl.toLowerCase().includes('siliconflow.cn')
    return withKey(
      `https://api.siliconflow.${isCn ? 'cn' : 'com'}/v1/user/info`,
      apiKey,
      signal,
      b => parseSiliconFlowBalance(b, isCn),
    )
  },
  openrouter: (_baseUrl, apiKey, signal) => withKey('https://openrouter.ai/api/v1/credits', apiKey, signal, parseOpenRouterCredits),
  novita: (_baseUrl, apiKey, signal) => withKey('https://api.novita.ai/v3/user/balance', apiKey, signal, parseNovitaBalance),
}

export function isSupportedBalanceProvider(id: string): boolean {
  return Object.hasOwn(QUERIES, id)
}

/** Query the account balance a provider's base URL resolves to. */
export async function getBalance(
  baseUrl: string,
  apiKey: string,
  balances: readonly UsageDetector[],
  signal?: AbortSignal,
): Promise<UsageResult> {
  if (apiKey.trim() === '') return failure('API key is empty')

  const provider = detectBalanceProvider(baseUrl, balances)
  if (!provider) return failure('Unknown balance provider')
  const query = Object.hasOwn(QUERIES, provider) ? QUERIES[provider] : undefined
  if (query === undefined) return failure(`Unsupported balance provider: ${provider}`)
  return query(baseUrl, apiKey, signal)
}
