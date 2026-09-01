/** Circuit breaker + retry logic for the LLM call. 5 consecutive rate-limit
 *  failures → open for 30s; subsequent calls short-circuit with
 *  `CircuitBreakerOpen` so a flapping provider doesn't burn budget. Each
 *  retry honors the provider's `retry-after` header (rate-limit path) or
 *  backs off exponentially with jitter.
 *
 *  State is keyed PER MODEL (the caller passes `ctx.llmStream.model`): a
 *  drained/busy provider must not starve other models' turns — zhipu 429s
 *  used to trip the process-global breaker and short-circuit every ollama /
 *  minimax request that followed. */
import { classifyApiError, isAuthReason } from './error-classifier.js';
import logger from '@/utils/logger.js';

const log = logger('loop');

/** CC `withRetry.ts:52` parity — DEFAULT_MAX_RETRIES = 10. The foreground query
 *  loop retries up to this many times before bailing. 529 (overloaded) is
 *  capped tighter at 3 (CC MAX_529_RETRIES) to avoid amplifying capacity
 *  cascades: each retry is 3-10x gateway amplification. */
export const MAX_RETRIES = 10;
export const MAX_529_RETRIES = 3;
export const BASE_DELAY_MS = 500;
export const LLM_TIMEOUT_MS = 120_000;
export const CB_FAILURE_THRESHOLD = 5;
export const CB_OPEN_TIMEOUT_MS = 30_000;

interface BreakerState {
  failures: number;
  openedAt: number;
  reason: string;
}

const breakers = new Map<string, BreakerState>();

function stateFor(key: string): BreakerState {
  let s = breakers.get(key);
  if (!s) {
    s = { failures: 0, openedAt: 0, reason: '' };
    breakers.set(key, s);
  }
  return s;
}

export class CircuitBreakerOpen extends Error {
  constructor(reason?: string) {
    super(reason ? `Circuit breaker open — ${reason}` : 'Circuit breaker open — LLM temporarily unavailable');
    this.name = 'CircuitBreakerOpen';
  }
}

/** Provider account out of money — a permanent state, not a transient limit.
 *  Excluded from retry AND the circuit breaker: retrying burns the retry
 *  budget for nothing, and tripping the breaker on it would short-circuit
 *  every OTHER provider's requests (the breaker is process-global). The user
 *  must top up the account; no code path can make it succeed sooner. */
export function isInsufficientBalance(err: Error): boolean {
  return classifyApiError(err).reason === 'billing';
}
/** Credential/endpoint rejection — broken key, revoked OAuth, blocked
 *  account. Non-retryable AND a failover trigger (hermes `classified.is_auth`
 *  → `_try_activate_fallback`). */
export function isAuthError(err: Error): boolean {
  return isAuthReason(classifyApiError(err).reason);
}
/** Delegates retryability to the structured classifier (error_classifier.py
 *  parity) — replaces the old 400/invalid/bad-request regex, which wrongly
 *  marked context-overflow 400s and thinking-signature 400s as terminal. */
export function isRetryable(err: Error): boolean {
  return classifyApiError(err).retryable;
}
/** True for a per-credential throttle (trips the breaker). Overload is NOT a
 *  per-credential rate limit — same backoff, but no breaker/pool rotation. */
export function isRateLimit(err: Error): boolean {
  const r = classifyApiError(err).reason;
  return r === 'rate_limit' || r === 'upstream_rate_limit';
}
/** Context is too large — compact, don't failover. Covers context_overflow
 *  and long_context_tier (compress-and-retry); payload_too_large is excluded
 *  (it has its own shouldCompress but is not a context-window issue). */
export function isContextOverflow(err: Error): boolean {
  const c = classifyApiError(err);
  return c.shouldCompress && c.reason !== 'payload_too_large';
}
/** Provider safety filter rejected the prompt — deterministic per-request,
 *  don't retry unchanged; failover instead (hermes content_policy_blocked). */
export function isModeration(err: Error): boolean {
  return classifyApiError(err).reason === 'content_policy_blocked';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function breakerBeforeInvoke(key: string): void {
  const s = stateFor(key);
  if (s.openedAt > 0) {
    if (Date.now() - s.openedAt < CB_OPEN_TIMEOUT_MS) throw new CircuitBreakerOpen(s.reason);
    log.info({ key }, 'Circuit breaker half-open — probing');
    s.reason = '';
  }
}
export function breakerSuccess(key: string): void {
  const s = stateFor(key);
  s.failures = 0;
  s.openedAt = 0;
  s.reason = '';
}
/** Count a rate-limit failure; returns true when this call tripped the
 *  breaker open (5 consecutive) so the caller can short-circuit immediately. */
export function breakerRateLimit(key: string, e: Error): boolean {
  const s = stateFor(key);
  s.failures++;
  if (s.failures >= CB_FAILURE_THRESHOLD) {
    s.openedAt = Date.now();
    s.reason = e.message.slice(0, 200);
    log.error({ key, consecutiveFailures: s.failures, reason: s.reason }, 'Circuit breaker opened');
    return true;
  }
  return false;
}
export function breakerExhausted(key: string, lastErr: Error | null): void {
  const s = stateFor(key);
  s.failures++;
  if (s.failures >= CB_FAILURE_THRESHOLD) {
    s.openedAt = Date.now();
    s.reason = (lastErr?.message ?? '').slice(0, 200);
    log.error({ key, consecutiveFailures: s.failures, reason: s.reason }, 'Circuit breaker opened (exhausted)');
  }
}

export function retryDelay(e: Error, attempt: number): number {
  if (!isRateLimit(e)) return BASE_DELAY_MS * Math.pow(2, attempt) + Math.random() * 300;
  const headers = (e as any).headers as Record<string, string> | undefined;
  const retryAfter = headers?.['retry-after'];
  return (retryAfter ? parseInt(retryAfter) * 1000 : 5000) + Math.random() * 1000;
}

export { sleep };
