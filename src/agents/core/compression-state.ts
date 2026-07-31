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

import { readFileSync } from "node:fs";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { getLuckyDir } from "@/config/index.js";

export type FailureKind = "auth" | "network" | "generic";

export type CompressionState = {
  /** Epoch ms; automatic compaction is blocked while `Date.now() < cooldownUntil`. */
  cooldownUntil: number;
  /** Most-recent summary LLM error, for the warning banner. */
  lastSummaryError?: string;
  /** No-op compact attempts since the last successful one (hermes `_ineffective_compression_count`). */
  ineffectiveCount: number;
  /** Consecutive truncation-fallback compactions (hermes `_fallback_compression_streak`). */
  fallbackStreak: number;
  /** Auth (401/403) summary failure — abort next compaction without fallback. */
  lastAuthFailure: boolean;
  /** Network/stream-close summary failure — abort next compaction without fallback. */
  lastNetworkFailure: boolean;
  /** Defer one turn's effectiveness check (hermes `_compute_preflight_decision`). */
  awaitingRealUsageAfterCompaction: boolean;
};

const state = new Map<string, CompressionState>();

// ── restart hot-recovery (Hermes persists the compressor instance) ──────
// The anti-thrash fields a restart must remember (a repeatedly-failing
// summariser shouldn't get a fresh chance on every boot) are mirrored to
// `~/.lucky/sessions/<id>/compression-state.json`. `ineffectiveCount` is a
// runtime counter and stays in-memory (Hermes parity). Sync read on first
// access (one tiny file per session, like the checkpoint layer); writes are
// fire-and-forget so a mutator never blocks the agent loop.
const loaded = new Set<string>();
function stateFilePath(sessionId: string): string {
  return join(getLuckyDir(), "sessions", sessionId, "compression-state.json");
}
/** Merge persisted anti-thrash fields into a freshly-created state, once. */
function loadFromDisk(sessionId: string, s: CompressionState): void {
  if (loaded.has(sessionId)) return;
  loaded.add(sessionId);
  try {
    const p = JSON.parse(readFileSync(stateFilePath(sessionId), "utf-8"));
    if (typeof p.cooldownUntil === "number") s.cooldownUntil = p.cooldownUntil;
    if (typeof p.fallbackStreak === "number") s.fallbackStreak = p.fallbackStreak;
    if (typeof p.lastAuthFailure === "boolean") s.lastAuthFailure = p.lastAuthFailure;
    if (typeof p.lastNetworkFailure === "boolean") s.lastNetworkFailure = p.lastNetworkFailure;
  } catch { /* absent/corrupt — start fresh */ }
}
/** Fire-and-forget persist of the durable anti-thrash fields. */
function persist(sessionId: string): void {
  const s = state.get(sessionId);
  if (!s) return;
  const data = {
    cooldownUntil: s.cooldownUntil,
    fallbackStreak: s.fallbackStreak,
    lastAuthFailure: s.lastAuthFailure,
    lastNetworkFailure: s.lastNetworkFailure,
  };
  void (async () => {
    try {
      await mkdir(join(getLuckyDir(), "sessions", sessionId), { recursive: true });
      await writeFile(stateFilePath(sessionId), JSON.stringify(data, null, 2));
    } catch { /* best-effort — in-memory state still works */ }
  })();
}

/** Returns the existing state for `sessionId`, creating a default if absent.
 *  On first access for a session the persisted anti-thrash fields are merged
 *  in from disk (restart hot-recovery). */
export function getOrCreate(sessionId: string): CompressionState {
  let s = state.get(sessionId);
  if (!s) {
    s = {
      cooldownUntil: 0,
      ineffectiveCount: 0,
      fallbackStreak: 0,
      lastAuthFailure: false,
      lastNetworkFailure: false,
      awaitingRealUsageAfterCompaction: false,
    };
    state.set(sessionId, s);
    loadFromDisk(sessionId, s);
  }
  return s;
}

/** True while the summary LLM is in cooldown (Date.now() < cooldownUntil). */
export function isInCooldown(sessionId: string): boolean {
  return Date.now() < getOrCreate(sessionId).cooldownUntil;
}

/** True when automatic compaction should be skipped: cooldown OR
 *  anti-thrash trip (ineffective >= 2 or fallback >= 2). Hermes
 *  `_automatic_compression_blocked` parity. */
export function isAutomaticBlocked(
  sessionId: string,
  ineffectiveTrip = 2,
  fallbackTrip = 2,
): boolean {
  const s = getOrCreate(sessionId);
  if (Date.now() < s.cooldownUntil) return true;
  if (s.ineffectiveCount >= ineffectiveTrip) return true;
  if (s.fallbackStreak >= fallbackTrip) return true;
  return false;
}

/** Record a summary LLM failure with cooldown + auth/network classification.
 *  `seconds` controls the cooldown window (default 60s, matches hermes). */
export function recordFailure(sessionId: string, error: string, kind: FailureKind, seconds = 60): void {
  const s = getOrCreate(sessionId);
  s.cooldownUntil = Date.now() + seconds * 1000;
  s.lastSummaryError = error;
  if (kind === "auth") s.lastAuthFailure = true;
  if (kind === "network") s.lastNetworkFailure = true;
  persist(sessionId);
}

/** Clear cooldown + auth/network flags after a successful summary.
 *  Hermes `compress()` records success and clears these fields. */
export function clearCooldown(sessionId: string): void {
  const s = getOrCreate(sessionId);
  s.cooldownUntil = 0;
  s.lastSummaryError = undefined;
  s.lastAuthFailure = false;
  s.lastNetworkFailure = false;
  persist(sessionId);
}

/** Bump ineffective count (no-op compact). Caller decides whether the
 *  count is cleared (on next successful compaction). */
export function bumpIneffective(sessionId: string): void {
  getOrCreate(sessionId).ineffectiveCount++;
}

/** Bump fallback-streak (truncation-fallback was used). Reset on the
 *  next LLM-summary success. */
export function bumpFallback(sessionId: string): void {
  const s = getOrCreate(sessionId);
  s.fallbackStreak++;
  persist(sessionId);
}

/** Bump effectiveness-count tracking AFTER a successful LLM-summary compact
 *  — defer the next turn's effectiveness check so the LLM has a chance to
 *  report real `usage_metadata` before we measure. Hermes clears this on
 *  the next `update_from_response()`. */
export function flagAwaitingRealUsage(sessionId: string): void {
  getOrCreate(sessionId).awaitingRealUsageAfterCompaction = true;
}

/** Called when LLM usage recording lands; if the compact-flagged turn
 *  has reported real prompt tokens, decide whether this session's compact
 *  was effective (returned below threshold). Hermes `_compute_preflight_decision` parity. */
export function recordPromptTokens(sessionId: string, promptTokens: number, thresholdTokens: number, baselineTokens = 0): boolean {
  const s = getOrCreate(sessionId);
  // Hermes: if the provider hasn't reported real usage yet, skip — defer.
  if (!s.awaitingRealUsageAfterCompaction) return false;
  s.awaitingRealUsageAfterCompaction = false;
  // Still over threshold after compact → ineffective.
  if (promptTokens >= thresholdTokens) {
    s.ineffectiveCount++;
    return true;
  }
  // Under threshold — reset ineffective, but if growth vs baseline is huge,
  // count as ineffective too (defensive — should never happen after a fresh compact).
  const growth = Math.max(0, promptTokens - baselineTokens);
  if (growth > Math.max(4096, Math.floor(thresholdTokens * 0.05))) {
    s.ineffectiveCount++;
    return true;
  }
  s.ineffectiveCount = 0;
  return false;
}

/** Wipe state for one session (called from /new and session-end).
 *  Module-level Map cleanup prevents unbounded growth. */
export function reset(sessionId: string): void {
  state.delete(sessionId);
  loaded.delete(sessionId);
}

/** Max in-flight compactions within a single turn (prevents a tight loop from
 *  re-compacting on every iteration). Hermes `MAX_COMPRESSION_ATTEMPTS`. */
export const MAX_COMPRESSION_ATTEMPTS = 3;

/** Mid-turn compaction gate — the between-API-calls / real-time path. Combines
 *  the per-turn attempt cap with the anti-thrash gate (cooldown / blocked) and
 *  the live token pressure. The hard-overflow check in `call-model.ts` is a
 *  separate forced gate; this is the advisory soft gate the loop evaluates
 *  before its next model call and after a tool-bearing overflow response.
 *  Hermes `should_compress` parity. */
export function shouldCompress(sessionId: string, totalTokens: number, threshold: number, attempts: number): boolean {
  if (attempts >= MAX_COMPRESSION_ATTEMPTS) return false;
  if (isInCooldown(sessionId) || isAutomaticBlocked(sessionId)) return false;
  return totalTokens > threshold;
}
