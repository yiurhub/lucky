/** Circuit breaker + retry logic for the LLM call. 5 consecutive rate-limit
 *  failures → open for 30s; subsequent calls short-circuit with
 *  `CircuitBreakerOpen` so a flapping provider doesn't burn budget. Each
 *  retry honors the provider's `retry-after` header (rate-limit path) or
 *  backs off exponentially with jitter. */
import logger from "@/utils/logger.js";

const log = logger("loop");

export const MAX_RETRIES = 3;
export const BASE_DELAY_MS = 500;
export const LLM_TIMEOUT_MS = 120_000;
export const CB_FAILURE_THRESHOLD = 5;
export const CB_OPEN_TIMEOUT_MS = 30_000;

let cbFailures = 0;
let cbOpenedAt = 0;
let lastBreakerReason = "";

export class CircuitBreakerOpen extends Error {
  constructor(reason?: string) {
    super(reason ? `Circuit breaker open — ${reason}` : "Circuit breaker open — LLM temporarily unavailable");
    this.name = "CircuitBreakerOpen";
  }
}

export function isRetryable(err: Error): boolean {
  const m = err.message.toLowerCase();
  if (/401|403|auth|unauthorized|forbidden/i.test(m)) return false;
  if (/400|invalid|bad request/i.test(m) && !m.includes("timeout")) return false;
  return true;
}
export function isRateLimit(err: Error): boolean { return /429|rate limit|too many/i.test(err.message); }
export function isContextOverflow(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /context.{0,20}(length|window|too long|exceed)|prompt.{0,20}(too long|exceed)|maximum context|context_length_exceeded|reduce.{0,20}length.{0,20}messages/i.test(m);
}
export function isModeration(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /sensitive|content_policy|safety|moderation|refused|safety_violation|\b1026\b/i.test(m);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function breakerBeforeInvoke(): void {
  if (cbOpenedAt > 0) {
    if (Date.now() - cbOpenedAt < CB_OPEN_TIMEOUT_MS) throw new CircuitBreakerOpen(lastBreakerReason);
    log.info("Circuit breaker half-open — probing");
    lastBreakerReason = "";
  }
}
export function breakerSuccess(): void { cbFailures = 0; cbOpenedAt = 0; lastBreakerReason = ""; }
export function breakerRateLimit(e: Error): void {
  cbFailures++;
  if (cbFailures >= CB_FAILURE_THRESHOLD) {
    cbOpenedAt = Date.now();
    lastBreakerReason = e.message.slice(0, 200);
    log.error({ consecutiveFailures: cbFailures, reason: lastBreakerReason }, "Circuit breaker opened");
  }
}
export function breakerExhausted(lastErr: Error | null): void {
  cbFailures++;
  if (cbFailures >= CB_FAILURE_THRESHOLD) {
    cbOpenedAt = Date.now();
    lastBreakerReason = (lastErr?.message ?? "").slice(0, 200);
  }
}

export function retryDelay(e: Error, attempt: number): number {
  if (!isRateLimit(e)) return BASE_DELAY_MS * Math.pow(2, attempt) + Math.random() * 300;
  const headers = (e as any).headers as Record<string, string> | undefined;
  const retryAfter = headers?.["retry-after"];
  return (retryAfter ? parseInt(retryAfter) * 1000 : 5000) + Math.random() * 1000;
}

export { sleep };