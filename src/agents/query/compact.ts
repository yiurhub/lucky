/** Compaction path (rewritten compactContext, no Command wrapper). */
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { compressionLock } from "../core/compression-lock.js";
import {
  isInCooldown, isAutomaticBlocked, bumpFallback, bumpIneffective,
  clearCooldown, flagAwaitingRealUsage,
  recordFailure as recordCompressionFailure, recordPromptTokens,
} from "../core/compression-state.js";
import { getCompactPrompt, formatCompactSummary } from "../core/prompt.js";
import { compactMessages, extractText, stripCompactionMarkers, estimateTokens, SUMMARY_INPUT_FRACTION, getMsgType } from "../graph/index.js";
import { repairMessageSequence, sanitizeContentBlocks } from "../core/message-filter.js";
import { loadConfig } from "@/config/index.js";
import { countTokens } from "@/utils/token/count.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";
import type { AgentStateType } from "../core/state.js";
import type { LoopContext, TurnOptions } from "./types.js";

const SMALL_CTX_LIMIT = 512_000;
const SMALL_CTX_FLOOR_PCT = 0.75;
const DEGEN_RATIO = 0.85;

export function compactionThresholdTokens(window: number, maxOut: number, pct: number): number {
  const effWindow = Math.max(1, window - maxOut);
  const effPct = window < SMALL_CTX_LIMIT ? Math.max(pct, SMALL_CTX_FLOOR_PCT) : pct;
  let t = effWindow * effPct;
  if (t >= window) t = window * DEGEN_RATIO;
  return Math.floor(t);
}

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

/** Replace the message list with a compacted summary + token-budgeted tail,
 *  re-attaching recently-read files (CC `createPostCompactFileAttachments`). */
export async function runCompaction(state: AgentStateType, ctx: LoopContext, opts: TurnOptions): Promise<{ messages?: BaseMessage[]; compacted: boolean; metadata?: Record<string, unknown> }> {
  const sid = state.sessionId;
  const lockHandle = await compressionLock.acquire(sid);
  try {
    try {
      const { firePreCompress } = await import("@/services/providers/memory/hooks.js");
      void firePreCompress({ sessionId: sid }, Array.isArray(state.messages) ? state.messages : []);
    } catch {}
    if (isInCooldown(sid) || isAutomaticBlocked(sid)) {
      try { const { setPhase } = await import("../../tui/stores/phase-store.js"); setPhase("done"); } catch {}
      return { compacted: false, metadata: { ...(state.metadata as any), needsCompaction: false } };
    }
    const cfg = loadConfig();
    const tokenEst = (s: string) => countTokens(s);
    const onChunk = opts.onChunk as ((c: any) => void) | undefined;
    const emitProgress = (ratio: number): void => { onChunk?.({ type: "progress", ratio }); };
    emitProgress(0);
    const prompt = getCompactPrompt(
      typeof opts.compactPrompt === "string" && opts.compactPrompt.length > 0 ? opts.compactPrompt : undefined,
      (state.metadata as any)?.previousSummary,
    );
    const msgs0: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const inputTokens = estimateTokens(msgs0);
    let compactedOut: BaseMessage[] | null = null;
    if (inputTokens + ctx.maxTokens <= ctx.contextWindow) {
      emitProgress(1);
    } else {
      emitProgress(0.2);
      try {
        const llmStartedAt = Date.now();
        const rampMs = 8_000;
        const tick = setInterval(() => emitProgress(Math.min(0.9, 0.2 + ((Date.now() - llmStartedAt) / rampMs) * 0.7)), 200);
        try {
          const llmCall = async (m: BaseMessage[]) => ctx.llmNostream.invoke(sanitizeContentBlocks(repairMessageSequence(m)));
          compactedOut = await compactMessages(
            msgs0, prompt, llmCall,
            cfg.compaction.keepRecentTokens, cfg.compaction.summaryMaxTokens,
            cfg.compaction.toolOutputTrimChars, tokenEst, Math.floor(ctx.contextWindow * SUMMARY_INPUT_FRACTION),
          );
        } finally { clearInterval(tick); }
        emitProgress(0.95);
      } catch (e: any) {
        emitProgress(0.95);
        const msg = (e?.message ?? "").toLowerCase();
        const isAuth = /401|403|auth|unauthorized|forbidden|invalid.*key|api.*key/i.test(msg);
        const isNet = /(?:econn|etimedout|enotfound|eai_again|fetch failed|socket hang up|network|stream.*closed)/i.test(msg);
        if (isAuth || isNet) {
          recordCompressionFailure(sid, e.message ?? String(e), isAuth ? "auth" : "network");
          try { const { setPhase } = await import("../../tui/stores/phase-store.js"); setPhase("done"); } catch {}
          return { compacted: false, metadata: { ...(state.metadata as any), needsCompaction: false } };
        }
        bumpFallback(sid);
        recordCompressionFailure(sid, e.message ?? String(e), "generic", (cfg.compaction as any).cooldownSeconds ?? 60);
        // No reattachFiles here — the common path (line below) reattaches once.
        // Wrapping here doubled the fast-resume file content in the fallback path.
        compactedOut = [
          new HumanMessage({ content: `[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.\n\n--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---`, id: "__compaction_summary__", additional_kwargs: { kind: "compaction_summary" } as any }),
          ...keepRecentByTokensLocal(msgs0, cfg.compaction.keepRecentTokens),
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
      dispatch(EVENTS.COMPACTION_DONE, { sessionId: sid, before: msgs0.length, after: finalMessages.length, ...(summary ? { summary } : {}), trigger: "auto" });
      finalMessages = await reattachFiles(state, ctx, finalMessages);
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

/** Re-attach recently-read files after compaction (CC fast-resume parity). */
async function reattachFiles(state: AgentStateType, ctx: LoopContext, finalMessages: BaseMessage[]): Promise<BaseMessage[]> {
  try {
    const { pickFastResumePaths, POST_COMPACT_MAX_TOKENS_PER_FILE, POST_COMPACT_TOKEN_BUDGET } = await import("@/services/session/read-state.js");
    const { readFile, resolveMaxTokens } = await import("@/services/filesystem/index.js");
    const tail = finalMessages.filter((m: any) => (m as any).id !== "__compaction_summary__");
    const preservedPaths = new Set<string>();
    for (const m of tail) {
      const tcs = (m as any).tool_calls;
      if (Array.isArray(tcs)) for (const tc of tcs) if (tc?.args?.file_path) preservedPaths.add(tc.args.file_path);
    }
    const candidates = pickFastResumePaths(state.sessionId, preservedPaths);
    const tokenEst = (s: string) => countTokens(s);
    const perFileCap = Math.min(POST_COMPACT_MAX_TOKENS_PER_FILE, resolveMaxTokens());
    const resumed: Array<{ path: string; content: string }> = [];
    let used = 0;
    for (const path of candidates) {
      if (used >= POST_COMPACT_TOKEN_BUDGET) break;
      let raw: string;
      try { raw = (await readFile(path, state.sessionId, { tokens: perFileCap })) as string; } catch { continue; }
      if (!raw || raw.startsWith("Error:")) continue;
      const capped = capByTokensLocal(raw, perFileCap, tokenEst);
      const tok = tokenEst(capped);
      if (used + tok > POST_COMPACT_TOKEN_BUDGET) continue;
      resumed.push({ path, content: capped }); used += tok;
    }
    if (!resumed.length) return finalMessages;
    const body = resumed.map(({ path, content }) => `--- ${path} ---\n${content}`).join("\n\n");
    const resumeMsg = new HumanMessage({ content: `[Fast resume after compaction — recently read files re-attached for context]\n\n${body}`, id: "__compaction_resume__", additional_kwargs: { kind: "compaction_resume" } as any });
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

function logger() {
  // Lazy require to avoid cycle with utils/logger.ts during module load.
  // (Same trick the loop's main entry used.)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require("../utils/logger.js") as { default: (ns: string) => { warn: (o: any, m: string) => void } }).default("loop");
}

