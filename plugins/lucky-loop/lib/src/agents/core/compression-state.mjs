import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readFileSync } from "node:fs";
//#region src/agents/core/compression-state.ts
/** Per-session compression state — hermes `ContextCompressor` parity.
*
*  Hermes stores `_ineffective_compression_count`, `_fallback_compression_streak`,
*  `_summary_failure_cooldown_until`, `_last_summary_auth_failure`, etc.
*  on the compressor instance. Lucky's `compactContext` is a closure
*  inside `createNodes()` that can be rebuilt across `/compact`, model
*  switches, or resume-from-checkpoint — so per-instance state would
*  drift across boundaries. Module-level keyed by `sessionId` is the
*  TS analogue that survives graph rebuilds.
*
*  Cooldowns are time-based (epoch ms); they survive process restart
*  trivially — a restart just gives a fresh cooldown window, which is
*  fine because a restart means the offending LLM may now be reachable.
*
*  Pause/resume of in-flight tasks is implicit (see compression-lock.ts).
*  No additional pause logic here. */
init_config();
const state = /* @__PURE__ */ new Map();
const loaded = /* @__PURE__ */ new Set();
function stateFilePath(sessionId) {
	return join(getLuckyDir(), "sessions", sessionId, "compression-state.json");
}
/** Merge persisted anti-thrash fields into a freshly-created state, once. */
function loadFromDisk(sessionId, s) {
	if (loaded.has(sessionId)) return;
	loaded.add(sessionId);
	try {
		const p = JSON.parse(readFileSync(stateFilePath(sessionId), "utf-8"));
		if (typeof p.cooldownUntil === "number") s.cooldownUntil = p.cooldownUntil;
		if (typeof p.fallbackStreak === "number") s.fallbackStreak = p.fallbackStreak;
		if (typeof p.lastAuthFailure === "boolean") s.lastAuthFailure = p.lastAuthFailure;
		if (typeof p.lastNetworkFailure === "boolean") s.lastNetworkFailure = p.lastNetworkFailure;
	} catch {}
}
/** Fire-and-forget persist of the durable anti-thrash fields. */
function persist(sessionId) {
	const s = state.get(sessionId);
	if (!s) return;
	const data = {
		cooldownUntil: s.cooldownUntil,
		fallbackStreak: s.fallbackStreak,
		lastAuthFailure: s.lastAuthFailure,
		lastNetworkFailure: s.lastNetworkFailure
	};
	(async () => {
		try {
			await mkdir(join(getLuckyDir(), "sessions", sessionId), { recursive: true });
			await writeFile(stateFilePath(sessionId), JSON.stringify(data, null, 2));
		} catch {}
	})();
}
/** Returns the existing state for `sessionId`, creating a default if absent.
*  On first access for a session the persisted anti-thrash fields are merged
*  in from disk (restart hot-recovery). */
function getOrCreate(sessionId) {
	let s = state.get(sessionId);
	if (!s) {
		s = {
			cooldownUntil: 0,
			ineffectiveCount: 0,
			fallbackStreak: 0,
			lastAuthFailure: false,
			lastNetworkFailure: false,
			awaitingRealUsageAfterCompaction: false,
			consecutiveTimeoutFailures: 0,
			antiThrashRecoveryDeadline: 0
		};
		state.set(sessionId, s);
		loadFromDisk(sessionId, s);
	}
	return s;
}
/** True while the summary LLM is in cooldown (Date.now() < cooldownUntil). */
function isInCooldown(sessionId) {
	return Date.now() < getOrCreate(sessionId).cooldownUntil;
}
/** Hermes `_ANTI_THRASH_RECOVERY_SECONDS` — after this long continuously
*  blocked, allow ONE compaction probe (counters drop to 1 strike). */
const ANTI_THRASH_RECOVERY_SECONDS = 300;
/** True when automatic compaction should be skipped: cooldown OR
*  anti-thrash trip (ineffective >= 2 or fallback >= 2). Hermes
*  `_automatic_compression_blocked` parity, INCLUDING the recovery probe:
*  a trip blocks for 300s, then allows exactly one attempt (hermes #14694 —
*  the tripped verdict was judged against the transcript as it was then; the
*  conversation keeps growing and may hold compressible material again). */
function isAutomaticBlocked(sessionId, ineffectiveTrip = 2, fallbackTrip = 2) {
	const s = getOrCreate(sessionId);
	if (Date.now() < s.cooldownUntil) return true;
	if (!(s.ineffectiveCount >= ineffectiveTrip || s.fallbackStreak >= fallbackTrip)) return false;
	const now = Date.now();
	if (s.antiThrashRecoveryDeadline <= 0) {
		s.antiThrashRecoveryDeadline = now + ANTI_THRASH_RECOVERY_SECONDS * 1e3;
		return true;
	}
	if (now < s.antiThrashRecoveryDeadline) return true;
	s.antiThrashRecoveryDeadline = 0;
	if (s.ineffectiveCount >= ineffectiveTrip) s.ineffectiveCount = 1;
	if (s.fallbackStreak >= fallbackTrip) {
		s.fallbackStreak = 1;
		persist(sessionId);
	}
	return false;
}
/** Hermes timeout cooldown ladder (60 → 300 → 900, consecutive timeouts). */
const TIMEOUT_COOLDOWN_LADDER = [
	60,
	300,
	900
];
/** Record a summary LLM failure with cooldown + classification. Kind
*  `timeout` climbs the hermes ladder; `network` (stream closed / bad JSON)
*  is 30s; `generic`/`auth` are 60s. */
function recordFailure(sessionId, error, kind, seconds) {
	const s = getOrCreate(sessionId);
	let window = seconds ?? 60;
	if (kind === "timeout") {
		s.consecutiveTimeoutFailures = Math.min(s.consecutiveTimeoutFailures + 1, TIMEOUT_COOLDOWN_LADDER.length);
		window = TIMEOUT_COOLDOWN_LADDER[s.consecutiveTimeoutFailures - 1];
	} else if (kind === "network") window = 30;
	else s.consecutiveTimeoutFailures = 0;
	s.cooldownUntil = Date.now() + window * 1e3;
	s.lastSummaryError = error;
	if (kind === "auth") s.lastAuthFailure = true;
	if (kind === "network" || kind === "timeout") s.lastNetworkFailure = true;
	persist(sessionId);
}
/** Clear ONLY the failure cooldown — hermes `_clear_compression_failure_cooldown`,
*  called by manual force compaction BEFORE running so `/compact` retries
*  immediately after an abort. Deliberately does NOT touch the auth/network
*  flags: they are set on a terminal failure and cleared by a successful
*  summary — clearing them eagerly would let the abort guard fall through to
*  the destructive static fallback (hermes #29559). */
function clearFailureCooldown(sessionId) {
	const s = getOrCreate(sessionId);
	s.cooldownUntil = 0;
	s.lastSummaryError = void 0;
	persist(sessionId);
}
/** Clear cooldown + auth/network flags + recovery deadline after a successful
*  summary. Hermes `compress()` records success and clears these fields. */
function clearCooldown(sessionId) {
	const s = getOrCreate(sessionId);
	s.cooldownUntil = 0;
	s.lastSummaryError = void 0;
	s.lastAuthFailure = false;
	s.lastNetworkFailure = false;
	s.consecutiveTimeoutFailures = 0;
	s.antiThrashRecoveryDeadline = 0;
	persist(sessionId);
}
/** Bump ineffective count (no-op compact). Caller decides whether the
*  count is cleared (on next successful compaction). */
function bumpIneffective(sessionId) {
	getOrCreate(sessionId).ineffectiveCount++;
}
/** Bump fallback-streak (truncation-fallback was used). Reset on the
*  next LLM-summary success. */
function bumpFallback(sessionId) {
	const s = getOrCreate(sessionId);
	s.fallbackStreak++;
	persist(sessionId);
}
/** Bump effectiveness-count tracking AFTER a successful LLM-summary compact
*  — defer the next turn's effectiveness check so the LLM has a chance to
*  report real `usage_metadata` before we measure. Hermes clears this on
*  the next `update_from_response()`. */
function flagAwaitingRealUsage(sessionId) {
	getOrCreate(sessionId).awaitingRealUsageAfterCompaction = true;
}
/** Called when LLM usage recording lands; if the compact-flagged turn
*  has reported real prompt tokens, decide whether this session's compact
*  was effective (returned below threshold). Hermes `_compute_preflight_decision` parity. */
function recordPromptTokens(sessionId, promptTokens, thresholdTokens, baselineTokens = 0) {
	const s = getOrCreate(sessionId);
	if (!s.awaitingRealUsageAfterCompaction) return false;
	s.awaitingRealUsageAfterCompaction = false;
	if (promptTokens >= thresholdTokens) {
		s.ineffectiveCount++;
		return true;
	}
	if (Math.max(0, promptTokens - baselineTokens) > Math.max(4096, Math.floor(thresholdTokens * .05))) {
		s.ineffectiveCount++;
		return true;
	}
	s.ineffectiveCount = 0;
	return false;
}
/** Mid-turn compaction gate — the between-API-calls / real-time path. Combines
*  the per-turn attempt cap with the anti-thrash gate (cooldown / blocked) and
*  the live token pressure. The hard-overflow check in `call-model.ts` is a
*  separate forced gate; this is the advisory soft gate the loop evaluates
*  before its next model call and after a tool-bearing overflow response.
*  Hermes `should_compress` parity. */
function shouldCompress(sessionId, totalTokens, threshold, attempts) {
	if (attempts >= 3) return false;
	if (isInCooldown(sessionId) || isAutomaticBlocked(sessionId)) return false;
	return totalTokens > threshold;
}
//#endregion
export { bumpFallback, bumpIneffective, clearCooldown, clearFailureCooldown, flagAwaitingRealUsage, getOrCreate, isAutomaticBlocked, isInCooldown, recordFailure, recordPromptTokens, shouldCompress };
