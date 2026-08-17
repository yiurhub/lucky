/** Compaction path (rewritten compactContext, no Command wrapper). */
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { compressionLock } from "../core/compression-lock.js";
import {
  isInCooldown, isAutomaticBlocked, bumpFallback, bumpIneffective,
  clearCooldown, flagAwaitingRealUsage,
  recordFailure as recordCompressionFailure, recordPromptTokens,
} from "../core/compression-state.js";
import { getCompactPrompt, formatCompactSummary } from "../core/prompt.js";
import { compactMessages, extractText, stripCompactionMarkers, estimateTokens, getMsgType, buildStaticFallbackSummary } from "../graph/index.js";
import { repairMessageSequence, sanitizeContentBlocks } from "../core/message-filter.js";
import { compactionThresholdTokens, SUMMARY_END_MARKER } from "../core/compression-constants.js";
import { sleep } from "./breaker.js";
import type { StreamChunk } from "../coordinator/types.js";
import { loadConfig } from "@/config/index.js";
import { countTokens } from "@/utils/token/count.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";
import type { AgentStateType } from "../core/state.js";
import type { LoopContext, TurnOptions } from "./types.js";

// Re-exported so `query/turn.ts` imports the single threshold helper from here.
export { compactionThresholdTokens };

const TOOL_LOOP_THRESHOLD = 3;

export function toolFingerprint(ai: any): string {
  const calls = ai?.tool_calls ?? [];
  if (!calls.length) return "";
  return calls.map((c: any) => `${c?.name ?? ""}::${JSON.stringify(c?.args ?? {})}`).sort().join("|");
}

export function detectToolLoop(msgs: BaseMessage[]): boolean {
  let streak = 0, lastFp = "";
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (getMsgType(msgs[i]) !== "ai") continue;
    const fp = toolFingerprint(msgs[i]);
    if (!fp) break;
    if (fp !== lastFp) { if (lastFp === "") lastFp = fp; else break; }
    streak++;
    if (streak >= TOOL_LOOP_THRESHOLD) return true;
  }
  return false;
}

export type CompactionResult = { messages?: BaseMessage[]; compacted: boolean; metadata?: Record<string, unknown> };

/** Replace the message list with a compacted summary + token-budgeted tail,
 *  re-attaching recently-read files (CC `createPostCompactFileAttachments`).
 *  An async generator: yields `progress` chunks so the client's compaction
 *  bar animates on every path (in-turn auto, preflight, SSE) — the caller
 *  `yield*`s it and receives the result as the generator's return value. */
export async function* runCompaction(state: AgentStateType, ctx: LoopContext, opts: TurnOptions): AsyncGenerator<StreamChunk, CompactionResult> {
  const sid = state.sessionId;
  const lockHandle = await compressionLock.acquire(sid);
  try {
    try {
      const { firePreCompress } = await import("@/services/providers/memory/hooks.js");
      void firePreCompress({ sessionId: sid }, Array.isArray(state.messages) ? state.messages : []);
    } catch {}
    if (isInCooldown(sid) || isAutomaticBlocked(sid)) {
      return { compacted: false, metadata: { ...(state.metadata as any), needsCompaction: false } };
    }
    const cfg = loadConfig();
    const tokenEst = (s: string) => countTokens(s);
    // Progress frames removed — frontend has no progress frame
    const prompt = getCompactPrompt(
      typeof opts.compactPrompt === "string" && opts.compactPrompt.length > 0 ? opts.compactPrompt : undefined,
      (state.metadata as any)?.previousSummary,
    );
    const msgs0: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const inputTokens = estimateTokens(msgs0);
    let compactedOut: BaseMessage[] | null = null;
    if (inputTokens + ctx.maxTokens <= ctx.contextWindow) {
      // No compaction needed — return early
    } else {
      try {
        const llmCall = async (m: BaseMessage[]) => {
          // CC prompt-too-long retry ladder around the summariser call —
          // on a PTL signature the oldest turns are dropped and the call
          // retried (compact-ptl.ts, CC compact.ts:449-491 parity).
          const { invokeWithPTLRetry } = await import("../core/compact-ptl.js");
          const res = await invokeWithPTLRetry(
            m,
            (mm) => ctx.llmNostream.invoke(sanitizeContentBlocks(repairMessageSequence(mm))),
          );
          // Hermes aux_accounting parity: the compaction summary is an LLM
          // call — record its usage (aux-kind prefix on the messageId) so
          // cumulative usage stays accurate. Best-effort.
          try {
            const { recordAuxUsage } = await import("@/agents/checkpoint/index.js");
            recordAuxUsage(sid, "compact", res, ctx.llmNostream?.model ?? null);
          } catch { /* audit-only */ }
          return res;
        };
        compactedOut = yield* progressRamp(compactMessages(msgs0, prompt, llmCall, {
          thresholdTokens: compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, cfg.compaction.threshold),
          contextWindow: ctx.contextWindow,
          summaryMaxTokens: cfg.compaction.summaryMaxTokens,
          toolOutputTrimChars: cfg.compaction.toolOutputTrimChars,
          tokenCount: tokenEst,
        }), 0.2, 8_000);
      } catch (e: any) {
        const msg = (e?.message ?? "").toLowerCase();
        const isAuth = /401|403|auth|unauthorized|forbidden|invalid.*key|api.*key/i.test(msg);
        // Hermes failure classification: timeouts climb the 60→300→900
        // ladder; stream-close/bad-response is 30s; both abort WITHOUT the
        // destructive static fallback (#29559). Kind `timeout`/`network`
        // both arm lastNetworkFailure.
        const isTimeout = /etimedout|timed?\s*out|timeout/i.test(msg);
        const isNet = /(?:econn|enotfound|eai_again|fetch failed|socket hang up|stream.*closed|aborted)/i.test(msg);
        if (isAuth || isTimeout || isNet) {
          recordCompressionFailure(sid, e.message ?? String(e), isAuth ? "auth" : isTimeout ? "timeout" : "network");
          return { compacted: false, metadata: { ...(state.metadata as any), needsCompaction: false } };
        }
        bumpFallback(sid);
        recordCompressionFailure(sid, e.message ?? String(e), "generic", (cfg.compaction as any).cooldownSeconds ?? 60);
        // Deterministic digest (no LLM): user asks + tool names/file paths +
        // error text, capped. Hermes `_build_static_fallback_summary`. The
        // common path reattaches files once below — don't double-attach here.
        const fbTail = keepRecentByTokensLocal(msgs0, cfg.compaction.keepRecentTokens);
        compactedOut = [
          new HumanMessage({ content: `${buildStaticFallbackSummary(msgs0)}\n\n${SUMMARY_END_MARKER}`, id: "__compaction_summary__", additional_kwargs: { kind: "compaction_summary", summarized: msgs0.length - fbTail.length } as any }),
          ...fbTail,
        ];
      }
    }

    let finalMessages: BaseMessage[] = compactedOut ?? msgs0;
    const summaryMsg = compactedOut?.find((m: any) => (m as any).id === "__compaction_summary__");
    const summary = summaryMsg ? stripCompactionMarkers(extractText((summaryMsg as any).content || "")) : undefined;
    if (summaryMsg && summary) {
      (summaryMsg as any).additional_kwargs = { ...((summaryMsg as any).additional_kwargs ?? {}), summary, before: msgs0.length, after: finalMessages.length };
    }
    if (compactedOut) {
      clearCooldown(sid);
      flagAwaitingRealUsage(sid);
      try {
        const { fireSessionEnd } = await import("@/services/providers/memory/hooks.js");
        const tail0 = keepRecentByTokensLocal(msgs0, cfg.compaction.keepRecentTokens);
        const older0 = msgs0.slice(0, msgs0.length - tail0.length);
        if (older0.length >= 2 && msgs0.length >= 3) void fireSessionEnd({ sessionId: sid }, older0);
      } catch {}
      const summarized = (summaryMsg as any)?.additional_kwargs?.summarized;
      dispatch(EVENTS.COMPACTION_DONE, { sessionId: sid, before: msgs0.length, after: finalMessages.length, ...(summary ? { summary } : {}), ...(typeof summarized === "number" ? { summarized } : {}), trigger: "auto" });
      finalMessages = await reattachFiles(state.sessionId, finalMessages);
    } else {
      bumpIneffective(sid);
    }
    return {
      messages: finalMessages,
      compacted: !!compactedOut,
      metadata: { ...(state.metadata as any), needsCompaction: false, previousSummary: summary ? formatCompactSummary(summary) : undefined, compactionSummaryAt: Date.now(), preCompactionCount: msgs0.length },
    };
  } finally {
    lockHandle.release();
  }
}

/** keepRecentByTokens lives in graph/cache.ts; the loop only needs it for the
 *  truncation fallback + the fireSessionEnd older-slice. A local copy avoids
 *  exporting an internal helper. */
function keepRecentByTokensLocal(msgs: BaseMessage[], tokenBudget: number): BaseMessage[] {
  return estimateTokens(msgs) <= tokenBudget ? msgs : msgs.slice(Math.floor(msgs.length / 2));
}

/** Re-attach recently-read files after compaction (CC
 *  `createPostCompactFileAttachments` fast-resume parity), plus the plan-file
 *  reference (CC `createPlanAttachmentIfNeeded`). Shared by the auto path
 *  (below) and the manual `/compact` path (coordinator/compact.ts). */
export async function reattachFiles(sessionId: string, finalMessages: BaseMessage[]): Promise<BaseMessage[]> {
  try {
    const { pickFastResumePaths, POST_COMPACT_MAX_TOKENS_PER_FILE, POST_COMPACT_TOKEN_BUDGET } = await import("@/services/session/read-state.js");
    const { readFile, resolveMaxTokens } = await import("@/services/filesystem/index.js");
    const tail = finalMessages.filter((m: any) => (m as any).id !== "__compaction_summary__");
    const preservedPaths = new Set<string>();
    for (const m of tail) {
      const tcs = (m as any).tool_calls;
      if (Array.isArray(tcs)) for (const tc of tcs) if (tc?.args?.file_path) preservedPaths.add(tc.args.file_path);
    }
    const candidates = pickFastResumePaths(sessionId, preservedPaths);
    const tokenEst = (s: string) => countTokens(s);
    const perFileCap = Math.min(POST_COMPACT_MAX_TOKENS_PER_FILE, resolveMaxTokens());
    const resumed: Array<{ path: string; content: string }> = [];
    let used = 0;
    for (const path of candidates) {
      if (used >= POST_COMPACT_TOKEN_BUDGET) break;
      let raw: string;
      try { raw = (await readFile(path, sessionId, { tokens: perFileCap })) as string; } catch { continue; }
      if (!raw || raw.startsWith("Error:")) continue;
      const capped = capByTokensLocal(raw, perFileCap, tokenEst);
      const tok = tokenEst(capped);
      if (used + tok > POST_COMPACT_TOKEN_BUDGET) continue;
      resumed.push({ path, content: capped }); used += tok;
    }
    // CC `createPlanAttachmentIfNeeded`: an active plan file is re-referenced
    // after compaction so the model keeps it in context.
    let planPath: string | undefined;
    try {
      const { getPlan, getPlanFilePath } = await import("@/utils/plans.js");
      if (await getPlan(sessionId)) planPath = getPlanFilePath(sessionId);
    } catch { /* plan reference is best-effort */ }

    if (!resumed.length && !planPath) return finalMessages;
    const body = resumed.map(({ path, content }) => `--- ${path} ---\n${content}`).join("\n\n");
    const resumeMsg = new HumanMessage({
      content: `[Fast resume after compaction — recently read files re-attached for context]\n\n${body}`,
      id: "__compaction_resume__",
      additional_kwargs: { kind: "compaction_resume", ...(planPath ? { planPath } : {}) } as any,
    });
    const summaryMsg = finalMessages.find((m: any) => (m as any).id === "__compaction_summary__");
    return summaryMsg ? [summaryMsg, resumeMsg, ...tail] as BaseMessage[] : [resumeMsg, ...tail];
  } catch (e: any) {
    logger().warn({ err: e.message }, "fast-resume attachment failed (non-fatal)");
    return finalMessages;
  }
}

function capByTokensLocal(text: string, maxTokens: number, tokenEst: (s: string) => number): string {
  if (tokenEst(text) <= maxTokens) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tokenEst(text.slice(0, mid)) <= maxTokens) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + "…";
}

/** Yield a climbing progress ratio while `work` is pending, then return its
 *  result (rethrows on rejection). Replaces the old setInterval ramp — a
 *  yield is impossible from a timer callback, so the climb is driven by
 *  racing a 200ms sleep against the work promise (cap 0.9, same as before).
 * Progress frames removed — frontend has no progress frame. */
async function* progressRamp<T>(work: Promise<T>, startRatio: number, rampMs: number, stepMs = 200): AsyncGenerator<StreamChunk, T> {
  while (true) {
    const settled = await Promise.race([
      work.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
      sleep(stepMs).then(() => null),
    ]);
    if (settled) {
      if (settled.ok) return settled.v;
      throw settled.e;
    }
    // Progress frames removed — just wait for work to settle
  }
}

function logger() {
  // Lazy require to avoid cycle with utils/logger.ts during module load.
  // (Same trick the loop's main entry used.)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require("../utils/logger.js") as { default: (ns: string) => { warn: (o: any, m: string) => void } }).default("loop");
}

