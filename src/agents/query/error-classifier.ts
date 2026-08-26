/** API error classifier — verbatim port of Hermes `agent/error_classifier.py`
 *  (`classify_api_error` + the FailoverReason/ClassifiedError model + the
 *  priority-ordered pattern pipeline). Replaces lucky's old 5-regex breaker.ts
 *  surface: the retry/failover loop now consults one structured result with
 *  recovery hints (retryable / should_compress / should_rotate_credential /
 *  should_fallback / is_auth) instead of re-classifying the error itself.
 *
 *  Pipeline (priority order, see error_classifier.py:608-616):
 *    1. Provider-specific patterns (content-policy, thinking sig, tier gates)
 *    2. HTTP status code + message-aware refinement
 *    3. Error code classification
 *    4. Message pattern matching (billing vs rate_limit vs context vs auth)
 *    5. SSL cert verify (deterministic) → fail fast
 *    5b. SSL/TLS transient → retry as timeout
 *    6. Server disconnect + large session → context overflow
 *    7b. Stale-call circuit breaker → failover immediately
 *    7. Transport / timeout heuristics
 *    8. Fallback: unknown (retryable with backoff) */

/** Why an API call failed — determines recovery strategy. Verbatim enum
 *  values from error_classifier.py:24-72. */
export type FailoverReason =
  | 'auth'
  | 'auth_permanent'
  | 'billing'
  | 'rate_limit'
  | 'upstream_rate_limit'
  | 'overloaded'
  | 'server_error'
  | 'timeout'
  | 'ssl_cert_verification'
  | 'context_overflow'
  | 'payload_too_large'
  | 'image_too_large'
  | 'model_not_found'
  | 'provider_policy_blocked'
  | 'content_policy_blocked'
  | 'format_error'
  | 'invalid_encrypted_content'
  | 'multimodal_tool_content_unsupported'
  | 'thinking_signature'
  | 'long_context_tier'
  | 'oauth_long_context_beta_forbidden'
  | 'llama_cpp_grammar_pattern'
  | 'unknown';

/** Structured classification with recovery hints (error_classifier.py:78-97).
 *  The retry loop checks these instead of re-classifying the error. */
export interface ClassifiedError {
  reason: FailoverReason;
  statusCode: number | null;
  provider: string;
  model: string;
  message: string;
  /** False → abort; true → backoff and retry. */
  retryable: boolean;
  /** Context is too large — compact, don't failover. */
  shouldCompress: boolean;
  /** Credential exhausted/revoked — rotate to the next key. */
  shouldRotateCredential: boolean;
  /** Switch to the next model/provider in the fallback chain. */
  shouldFallback: boolean;
}

/** True for auth-class reasons (error_classifier.py:96-97). */
export function isAuthReason(r: FailoverReason): boolean {
  return r === 'auth' || r === 'auth_permanent';
}

// ── Provider-specific pattern tables (verbatim from error_classifier.py) ──

const BILLING_PATTERNS = [
  'insufficient credits',
  'insufficient_quota',
  'insufficient balance',
  'credit balance',
  'credits exhausted',
  'credits have been exhausted',
  'no usable credits',
  'top up your credits',
  'payment required',
  'billing hard limit',
  'exceeded your current quota',
  'account is deactivated',
  'plan does not include',
  'out of extra usage',
  'out of funds',
  'run out of funds',
  'balance_depleted',
  'model_not_supported_on_free_tier',
  'not available on the free tier',
  '余额',
  '充值',
  'quota exhausted',
  'no available resource',
];

const RATE_LIMIT_PATTERNS = [
  'rate limit',
  'rate_limit',
  'too many requests',
  'throttled',
  'requests per minute',
  'tokens per minute',
  'requests per day',
  'try again in',
  'please retry after',
  'resource_exhausted',
  'rate increased too quickly',
  'throttlingexception',
  'too many concurrent requests',
  'servicequotaexceededexception',
  'throttling',
];

const OVERLOADED_PATTERNS = [
  'overloaded',
  'temporarily overloaded',
  'service is temporarily overloaded',
  'service may be temporarily overloaded',
  'server is overloaded',
  'server overloaded',
  'service overloaded',
  'service is overloaded',
  'upstream overloaded',
  'currently overloaded',
  'at capacity',
  'over capacity',
];

const USAGE_LIMIT_PATTERNS = ['usage limit', 'quota', 'limit exceeded', 'key limit exceeded'];
const USAGE_LIMIT_TRANSIENT_SIGNALS = [
  'try again',
  'retry',
  'resets at',
  'reset in',
  'wait',
  'requests remaining',
  'periodic',
  'window',
];

const PAYLOAD_TOO_LARGE_PATTERNS = [
  'request entity too large',
  'payload too large',
  'error code: 413',
  'request_too_large',
  'request exceeds the maximum size',
];

const CONTEXT_OVERFLOW_PATTERNS = [
  'context length',
  'context size',
  'maximum context',
  'token limit',
  'too many tokens',
  'reduce the length',
  'exceeds the limit',
  'context window',
  'prompt is too long',
  'prompt exceeds max length',
  'max_tokens',
  'maximum number of tokens',
  'exceeds the max_model_len',
  'max_model_len',
  'prompt length',
  'input is too long',
  'maximum model length',
  'context length exceeded',
  'truncating input',
  'slot context',
  'n_ctx_slot',
  '超过最大长度',
  '上下文长度',
  'tokens in request more than max tokens allowed',
  'max input token',
  'input token',
  'exceeds the maximum number of input tokens',
  'maximum allowed input length',
];

const MODEL_NOT_FOUND_PATTERNS = [
  'is not a valid model',
  'invalid model',
  'model not found',
  'model_not_found',
  'does not exist',
  'no such model',
  'unknown model',
  'unsupported model',
];

const CONTENT_POLICY_BLOCKED_PATTERNS = [
  'flagged for possible cybersecurity risk',
  'trusted access for cyber',
  'violates our usage policies',
  "violates openai's usage policies",
  'your request was flagged by',
  'prompt was flagged by our safety',
  'responses cannot be generated due to safety',
  'content_filter',
  'responsibleaipolicyviolation',
  'new_sensitive',
  'sensitive',
  'content_policy',
  'safety_violation',
  'safety',
];

const AUTH_PATTERNS = [
  'invalid api key',
  'invalid_api_key',
  'gateway_auth_failed',
  'authentication',
  'unauthorized',
  'forbidden',
  'invalid token',
  'token expired',
  'token revoked',
  'access denied',
];

const TIMEOUT_MESSAGE_PATTERNS = [
  'timed out',
  'turn timed out',
  'request timed out',
  'deadline exceeded',
  'operation timed out',
  'upstream timed out',
  'stream stale',
];

const SERVER_DISCONNECT_PATTERNS = [
  'server disconnected',
  'peer closed connection',
  'connection reset by peer',
  'connection was closed',
  'network connection lost',
  'unexpected eof',
  'incomplete chunked read',
];

const SSL_CERT_VERIFY_PATTERNS = [
  'certificate verify failed',
  'certificate_verify_failed',
  'unable to get local issuer certificate',
  'self-signed certificate',
  'self signed certificate',
  'certificate has expired',
  'hostname mismatch, certificate is not valid',
  'unable to verify the first certificate',
];

const SSL_TRANSIENT_PATTERNS = ['[ssl:', 'ssl error', 'sslexception', 'ssl: wrong_version_number', 'ssl routines'];

const TRANSPORT_ERROR_TYPES = new Set([
  'ReadTimeout',
  'ConnectTimeout',
  'PoolTimeout',
  'ConnectError',
  'RemoteProtocolError',
  'ConnectionError',
  'ConnectionResetError',
  'ConnectionAbortedError',
  'BrokenPipeError',
  'TimeoutError',
  'ReadError',
  'ServerDisconnectedError',
  'SSLError',
  'SSLZeroReturnError',
  'SSLWantReadError',
  'SSLWantWriteError',
  'SSLEOFError',
  'SSLSyscallError',
  'APIConnectionError',
  'APITimeoutError',
]);

const EMPTY_PROVIDER_RESPONSE_PATTERNS = [
  'returned an empty response',
  'empty response despite retries',
  'provider returned an empty response',
  'model returning empty responses',
  'empty response stream',
];

// ── Error shape extractors ────────────────────────────────────────────────

/** Pull an HTTP status code off a LangChain/SDK error (several shapes). */
function extractStatusCode(error: any): number | null {
  const direct =
    error?.status ?? error?.statusCode ?? error?.response?.status ?? error?.response?.statusCode ?? error?.code;
  if (typeof direct === 'number' && direct >= 400 && direct < 600) return direct;
  if (typeof direct === 'string') {
    const m = direct.match(/\b([45]\d\d)\b/);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

/** A flattened lower-case message string across error.message + structured
 *  body (error_classifier.py:648-677). OpenRouter wraps upstream errors in
 *  metadata.raw, so the inner message is parsed too — otherwise the real
 *  cause ("context length exceeded") hides behind "Provider returned error". */
function extractCombinedMessage(error: any): { msg: string; statusCode: number | null } {
  const parts: string[] = [];
  const raw = String(error?.message ?? error ?? '').toLowerCase();
  if (raw) parts.push(raw);
  const body = error?.response?.data ?? error?.body ?? error?.error;
  let statusCode = extractStatusCode(error);
  if (typeof error?.name === 'string' && error.name === 'RateLimitError' && statusCode === null) statusCode = 429;
  if (body && typeof body === 'object') {
    const errObj = (body as any).error;
    if (errObj && typeof errObj === 'object') {
      const m = String(errObj.message ?? '').toLowerCase();
      if (m) parts.push(m);
    } else if (typeof (body as any).message === 'string') {
      parts.push(String((body as any).message).toLowerCase());
    }
  }
  return { msg: parts.join(' '), statusCode };
}

// ── Status-based classification (error_classifier.py:980+, condensed) ─────

function classifyByStatus(status: number, msg: string, ctx: Ctx, r: ResultFn): ClassifiedError | null {
  if (status === 401) {
    return r('auth', { retryable: false, shouldRotateCredential: true, shouldFallback: true, statusCode: status });
  }
  if (status === 403) {
    if (
      msg.includes('key limit exceeded') ||
      msg.includes('spending limit') ||
      BILLING_PATTERNS.some((p) => msg.includes(p))
    ) {
      return r('billing', { retryable: false, shouldRotateCredential: true, shouldFallback: true, statusCode: status });
    }
    return r('auth', { retryable: false, shouldFallback: true, statusCode: status });
  }
  if (status === 402) {
    // 402 is billing; "try again" in the body means transient usage limit
    // (treat as rate_limit), else permanent billing exhaustion.
    if (USAGE_LIMIT_TRANSIENT_SIGNALS.some((p) => msg.includes(p))) {
      return r('rate_limit', { retryable: true, statusCode: status });
    }
    return r('billing', { retryable: false, shouldRotateCredential: true, shouldFallback: true, statusCode: status });
  }
  if (status === 404) {
    if (BILLING_PATTERNS.some((p) => msg.includes(p))) {
      return r('billing', { retryable: false, shouldRotateCredential: true, shouldFallback: true, statusCode: status });
    }
    if (MODEL_NOT_FOUND_PATTERNS.some((p) => msg.includes(p))) {
      return r('model_not_found', { retryable: false, shouldFallback: true, statusCode: status });
    }
    // Generic 404 → unknown (a wrong endpoint path is common with local servers).
    return r('unknown', { retryable: true, statusCode: status });
  }
  if (status === 413) {
    return r('payload_too_large', { retryable: true, shouldCompress: true, statusCode: status });
  }
  if (status === 429) {
    if (OVERLOADED_PATTERNS.some((p) => msg.includes(p))) {
      return r('overloaded', { retryable: true, statusCode: status });
    }
    if (BILLING_PATTERNS.some((p) => msg.includes(p))) {
      return r('billing', { retryable: false, shouldRotateCredential: true, shouldFallback: true, statusCode: status });
    }
    return r('rate_limit', { retryable: true, statusCode: status });
  }
  if (status === 500 || status === 502) {
    return r('server_error', { retryable: true, statusCode: status });
  }
  if (status === 503 || status === 529) {
    return r('overloaded', { retryable: true, statusCode: status });
  }
  if (status === 400) {
    if (CONTEXT_OVERFLOW_PATTERNS.some((p) => msg.includes(p))) {
      return r('context_overflow', { retryable: true, shouldCompress: true, statusCode: status });
    }
    // Default 400 → format_error (non-retryable unless a provider-specific
    // 400 branch above already handled it).
    return r('format_error', { retryable: false, statusCode: status });
  }
  if (status >= 500) {
    return r('server_error', { retryable: true, statusCode: status });
  }
  if (status >= 400) {
    return r('format_error', { retryable: false, statusCode: status });
  }
  return null;
}

// ── Message-pattern classification (no status code) (error_classifier.py:1500+) ──

function classifyByMessage(msg: string, ctx: Ctx, r: ResultFn): ClassifiedError | null {
  if (EMPTY_PROVIDER_RESPONSE_PATTERNS.some((p) => msg.includes(p))) {
    return r('timeout', { retryable: true });
  }
  if (TIMEOUT_MESSAGE_PATTERNS.some((p) => msg.includes(p))) {
    return r('timeout', { retryable: true });
  }
  if (CONTENT_POLICY_BLOCKED_PATTERNS.some((p) => msg.includes(p))) {
    return r('content_policy_blocked', { retryable: false, shouldFallback: true });
  }
  if (PAYLOAD_TOO_LARGE_PATTERNS.some((p) => msg.includes(p))) {
    return r('payload_too_large', { retryable: true, shouldCompress: true });
  }
  if (CONTEXT_OVERFLOW_PATTERNS.some((p) => msg.includes(p))) {
    return r('context_overflow', { retryable: true, shouldCompress: true });
  }
  if (BILLING_PATTERNS.some((p) => msg.includes(p))) {
    return r('billing', { retryable: false, shouldRotateCredential: true, shouldFallback: true });
  }
  if (AUTH_PATTERNS.some((p) => msg.includes(p))) {
    return r('auth', { retryable: false, shouldFallback: true });
  }
  if (MODEL_NOT_FOUND_PATTERNS.some((p) => msg.includes(p))) {
    return r('model_not_found', { retryable: false, shouldFallback: true });
  }
  // rate_limit vs overloaded: overload phrasing wins over generic throttle
  // so a transient busy server backs off without rotating the credential.
  if (OVERLOADED_PATTERNS.some((p) => msg.includes(p))) {
    return r('overloaded', { retryable: true });
  }
  if (RATE_LIMIT_PATTERNS.some((p) => msg.includes(p))) {
    return r('rate_limit', { retryable: true });
  }
  if (USAGE_LIMIT_PATTERNS.some((p) => msg.includes(p))) {
    // Ambiguous usage-limit: transient if a retry signal is present.
    const transient = USAGE_LIMIT_TRANSIENT_SIGNALS.some((p) => msg.includes(p));
    return r(transient ? 'rate_limit' : 'billing', {
      retryable: transient,
      ...(transient ? {} : { shouldRotateCredential: true, shouldFallback: true }),
    });
  }
  return null;
}

interface Ctx {
  provider: string;
  model: string;
  approxTokens: number;
  contextLength: number;
  numMessages: number;
}
type ResultFn = (reason: FailoverReason, overrides?: Partial<ClassifiedError>) => ClassifiedError;

// ── Main entry (error_classifier.py:597-975) ──────────────────────────────

/** Classify an API error into a structured recovery recommendation. */
export function classifyApiError(
  error: unknown,
  opts: { provider?: string; model?: string; approxTokens?: number; contextLength?: number; numMessages?: number } = {}
): ClassifiedError {
  const e = (error ?? {}) as any;
  const { msg, statusCode } = extractCombinedMessage(e);
  const ctx: Ctx = {
    provider: (opts.provider ?? '').toLowerCase(),
    model: (opts.model ?? '').toLowerCase(),
    approxTokens: opts.approxTokens ?? 0,
    contextLength: opts.contextLength ?? 200_000,
    numMessages: opts.numMessages ?? 0,
  };
  const base = { provider: opts.provider ?? '', model: opts.model ?? '', message: String(e?.message ?? e ?? '') };
  const r: ResultFn = (reason, overrides) => ({
    statusCode,
    reason,
    retryable: true,
    shouldCompress: false,
    shouldRotateCredential: false,
    shouldFallback: false,
    ...base,
    ...overrides,
  });

  const errorType = typeof e?.name === 'string' ? e.name : '';

  // ── 1. Provider-specific patterns (highest priority) ──
  if (CONTENT_POLICY_BLOCKED_PATTERNS.some((p) => msg.includes(p))) {
    return r('content_policy_blocked', { retryable: false, shouldFallback: true });
  }
  if (
    statusCode === 400 &&
    msg.includes('thinking') &&
    (msg.includes('signature') || msg.includes('cannot be modified') || msg.includes('must remain as they were'))
  ) {
    return r('thinking_signature', { retryable: true, shouldCompress: false });
  }
  if (statusCode === 429 && msg.includes('extra usage') && msg.includes('long context')) {
    return r('long_context_tier', { retryable: true, shouldCompress: true });
  }
  if (statusCode === 400 && msg.includes('long context beta') && msg.includes('not yet available')) {
    return r('oauth_long_context_beta_forbidden', { retryable: true, shouldCompress: false });
  }
  if (
    statusCode === 400 &&
    (msg.includes('error parsing grammar') ||
      msg.includes('json-schema-to-grammar') ||
      (msg.includes('unable to generate parser') && msg.includes('template')))
  ) {
    return r('llama_cpp_grammar_pattern', { retryable: true, shouldCompress: false });
  }
  if (
    msg.includes('do not have an active grok subscription') ||
    (msg.includes('out of available resources') && msg.includes('grok'))
  ) {
    return r('auth', { retryable: false, shouldFallback: true });
  }

  // ── 2. HTTP status code classification ──
  if (statusCode !== null) {
    const byStatus = classifyByStatus(statusCode, msg, ctx, r);
    if (byStatus) return byStatus;
  }

  // ── 3. Error code / 4. message patterns (no usable status) ──
  const byMessage = classifyByMessage(msg, ctx, r);
  if (byMessage) return byMessage;

  // ── 5. SSL certificate verification → fail fast ──
  if (SSL_CERT_VERIFY_PATTERNS.some((p) => msg.includes(p))) {
    return r('ssl_cert_verification', { retryable: false, shouldFallback: false });
  }
  // ── 5b. SSL/TLS transient → retry as timeout ──
  if (SSL_TRANSIENT_PATTERNS.some((p) => msg.includes(p))) {
    return r('timeout', { retryable: true });
  }

  // ── 6. Server disconnect + large session → context overflow ──
  const isDisconnect = SERVER_DISCONNECT_PATTERNS.some((p) => msg.includes(p));
  if (isDisconnect && statusCode === null) {
    const isLarge =
      ctx.approxTokens > ctx.contextLength * 0.6 ||
      (ctx.contextLength <= 256_000 && (ctx.approxTokens > 120_000 || ctx.numMessages > 200));
    if (isLarge) {
      return r('context_overflow', { retryable: true, shouldCompress: true });
    }
    return r('timeout', { retryable: true });
  }

  // ── 7. Stale-call circuit breaker → failover immediately ──
  if (
    errorType === 'RuntimeError' &&
    msg.includes('consecutive stale attempts') &&
    msg.includes('aborting this call')
  ) {
    return r('timeout', { retryable: false, shouldFallback: true });
  }

  // ── 8. Transport / timeout heuristics ──
  if (
    TRANSPORT_ERROR_TYPES.has(errorType) ||
    (e instanceof Error && /^(Timeout|Network|Connection|Abort)Error$/.test(e.name))
  ) {
    return r('timeout', { retryable: true });
  }

  // ── 9. Fallback: unknown ──
  return r('unknown', { retryable: true });
}
