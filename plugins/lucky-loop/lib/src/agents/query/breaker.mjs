import logger, { init_logger } from "../../utils/logger.mjs";
import { classifyApiError } from "./error-classifier.mjs";
//#region src/agents/query/breaker.ts
init_logger();
const log = logger("loop");
const LLM_TIMEOUT_MS = 12e4;
const CB_OPEN_TIMEOUT_MS = 3e4;
const breakers = /* @__PURE__ */ new Map();
function stateFor(key) {
	let s = breakers.get(key);
	if (!s) {
		s = {
			failures: 0,
			openedAt: 0,
			reason: ""
		};
		breakers.set(key, s);
	}
	return s;
}
var CircuitBreakerOpen = class extends Error {
	constructor(reason) {
		super(reason ? `Circuit breaker open — ${reason}` : "Circuit breaker open — LLM temporarily unavailable");
		this.name = "CircuitBreakerOpen";
	}
};
/** Delegates retryability to the structured classifier (error_classifier.py
*  parity) — replaces the old 400/invalid/bad-request regex, which wrongly
*  marked context-overflow 400s and thinking-signature 400s as terminal. */
function isRetryable(err) {
	return classifyApiError(err).retryable;
}
/** True for a per-credential throttle (trips the breaker). Overload is NOT a
*  per-credential rate limit — same backoff, but no breaker/pool rotation. */
function isRateLimit(err) {
	const r = classifyApiError(err).reason;
	return r === "rate_limit" || r === "upstream_rate_limit";
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function breakerBeforeInvoke(key) {
	const s = stateFor(key);
	if (s.openedAt > 0) {
		if (Date.now() - s.openedAt < 3e4) throw new CircuitBreakerOpen(s.reason);
		log.info({ key }, "Circuit breaker half-open — probing");
		s.reason = "";
	}
}
function breakerSuccess(key) {
	const s = stateFor(key);
	s.failures = 0;
	s.openedAt = 0;
	s.reason = "";
}
/** Count a rate-limit failure; returns true when this call tripped the
*  breaker open (5 consecutive) so the caller can short-circuit immediately. */
function breakerRateLimit(key, e) {
	const s = stateFor(key);
	s.failures++;
	if (s.failures >= 5) {
		s.openedAt = Date.now();
		s.reason = e.message.slice(0, 200);
		log.error({
			key,
			consecutiveFailures: s.failures,
			reason: s.reason
		}, "Circuit breaker opened");
		return true;
	}
	return false;
}
function breakerExhausted(key, lastErr) {
	const s = stateFor(key);
	s.failures++;
	if (s.failures >= 5) {
		s.openedAt = Date.now();
		s.reason = (lastErr?.message ?? "").slice(0, 200);
		log.error({
			key,
			consecutiveFailures: s.failures,
			reason: s.reason
		}, "Circuit breaker opened (exhausted)");
	}
}
function retryDelay(e, attempt) {
	if (!isRateLimit(e)) return 500 * Math.pow(2, attempt) + Math.random() * 300;
	const retryAfter = e.headers?.["retry-after"];
	return (retryAfter ? parseInt(retryAfter) * 1e3 : 5e3) + Math.random() * 1e3;
}
//#endregion
export { CB_OPEN_TIMEOUT_MS, CircuitBreakerOpen, LLM_TIMEOUT_MS, breakerBeforeInvoke, breakerExhausted, breakerRateLimit, breakerSuccess, isRateLimit, isRetryable, retryDelay, sleep };
