/** Manual `/compact` + gateway session hygiene + archive fallback. Both
 *  routes converge on `compactMessages` from the graph module; the
 *  difference is who triggers them (user-initiated /compact vs the
 *  pre-turn 85% safety net) and whether progress chunks are emitted. */
import type { BaseMessage } from "@langchain/core/messages";
import { RemoveMessage } from "@langchain/core/messages";
import logger from "@/utils/logger.js";
import { join } from "path";
import { existsSync } from "fs";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { getSession, loadFullMessages } from "@/services/session/sessions.js";
import { sanitizeContentBlocks } from "../core/message-filter.js";
import { getCompactPrompt } from "../core/prompt.js";
import { compactionThresholdTokens } from "../core/compression-constants.js";
import { compactMessages, extractText, getMsgType, rebuildMessage, stripCompactionMarkers } from "../graph/index.js";
import { countTokens } from "@/utils/token/count.js";
import { persistCheckpoint, decodeCheckpoint, readLatestCheckpoint } from "../checkpoint/index.js";
import { getAgentState, updateAgentState } from "./state.js";
import { createLLM } from "../factory/llm.js";
import { getChatAgent } from "../factory/init.js";

const log = logger("agent");

const GATEWAY_TOKEN_THRESHOLD = 0.85;
const GATEWAY_MIN_MESSAGES = 20;

/** Gateway Session Hygiene — runs BEFORE the agent processes a message.
 *  If the session's live prompt size has crossed the FIXED 85% token
 *  threshold OR has exceeded 400 messages, run the same
 *  compression flow (`compactMessages`) and persist the result.
 *  The next `loadFullMessages` call returns the compacted state,
 *  so the agent's first LLM call sees a smaller prompt. */
export async function maybeGatewayCompress(sessionId: string): Promise<void> {
  const messages = await loadFullMessages(sessionId);
  if (messages.length < GATEWAY_MIN_MESSAGES) return; // cold / too short to compress
  // Estimate current tokens: prefer the latest assistant's `inputTokens`
  // (real provider-reported size of the last call), fall back to BPE.
  let currentTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && typeof m.inputTokens === "number" && m.inputTokens > 0) {
      currentTokens = m.inputTokens;
      break;
    }
  }
  if (currentTokens === 0) {
    for (const m of messages) {
      if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
    }
  }
  // Pull contextWindow from the model config the session is bound to.
  const session = await getSession(sessionId);
  if (!session) return;
  const modelInfo = getEffectiveModelConfig(session.config.model);
  const window = modelInfo?.model.contextWindow ?? 0;
  if (window <= 0) return;
  const ratio = currentTokens / window;
  if (ratio < GATEWAY_TOKEN_THRESHOLD) return;
  log.warn({ sessionId, currentTokens, window, ratio, threshold: GATEWAY_TOKEN_THRESHOLD }, "gateway hygiene: token ratio exceeded");
  await runGatewayCompact(sessionId, messages, "token-ratio", window);
}

/** Shared compact + persist path for both triggers. Manual `/compact`
 *  routes via `compactSession` (above) and passes a real progress callback;
 *  gateway hygiene here is the background path — same chunk shape so a TUI
 *  listener (when attached) sees the same CC ProgressBar fill. */
export async function runGatewayCompact(
  sessionId: string,
  messages: any[],
  reason: string,
  window: number,
  onChunk?: (chunk: { type: string; ratio: number }) => void,
): Promise<void> {
  const cfg = loadConfig();
  const emit = (ratio: number): void => onChunk?.({ type: "progress", ratio });
  emit(0);
  emit(0.1);
  emit(0.2);
  // Summariser runs as a direct LLM call, NOT through invoke(). Recursing
  // through the graph re-enters runMessage → maybeGatewayCompress → another
  // compact, with the per-thread inflight gate aborting each prior run
  // before it completes (the deadlock test_vision hit).
  const llmCall = async (msgs: any[]) => {
    const llm = await createLLM(false, sessionId);
    const { repairMessageSequence } = await import("../core/message-filter.js");
    // Same as compactSession — direct llm.invoke bypasses transport.prepareMessages,
    // so the typeless-block filter must be applied inline to avoid the 400
    // `messages[N].content[M].type` rejection.
    return await llm.invoke(sanitizeContentBlocks(repairMessageSequence(msgs)));
  };
  const summaryPrompt = "Summarise the earlier conversation into a compact paragraph that preserves the user's intent, decisions made, and any open threads.";
  const llmStartedAt = Date.now();
  const rampMs = 8_000;
  const tick = setInterval(() => {
    const elapsed = Date.now() - llmStartedAt;
    emit(Math.min(0.9, 0.2 + (elapsed / rampMs) * 0.7));
  }, 200);
  let compacted: BaseMessage[] | null;
  try {
    compacted = await compactMessages(messages, summaryPrompt, llmCall, {
      thresholdTokens: compactionThresholdTokens(window, 0, cfg.compaction.threshold),
      contextWindow: window,
      summaryMaxTokens: cfg.compaction.summaryMaxTokens,
      toolOutputTrimChars: cfg.compaction.toolOutputTrimChars,
      tokenCount: countTokens,
    });
  } finally {
    clearInterval(tick);
  }
  emit(0.95);
  if (!compacted) return;
  // Drop every pre-compaction message by id so applyMessagesReducer clears
  // them; guard the id — id-less RemoveMessage sentinels match nothing.
  const current = (await getAgentState(sessionId))?.values?.messages ?? [];
  const removeOld = (Array.isArray(current) ? current : [])
    .filter((m: any) => typeof m?.id === "string")
    .map((m: any) => new RemoveMessage({ id: m.id }));
  await updateAgentState(sessionId, {
    messages: [...removeOld, ...compacted],
  });
  emit(1);
  log.info({ sessionId, reason, before: messages.length, after: compacted.length }, "gateway hygiene: compaction done");
}

/** Read raw BaseMessage[] from the archive SQLite — used when the checkpoint
 *  is empty (e.g. after prune) but the archive has history. */
export async function readArchiveMessages(sessionId: string): Promise<BaseMessage[]> {
  const dbPath = join(getLuckyDir(), "sessions", sessionId, "checkpoints.db");
  if (!existsSync(dbPath)) return [];
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const rows = db.prepare(
      `SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`,
    ).all(sessionId) as Array<{ message: Buffer | string }>;
    const raws: BaseMessage[] = [];
    for (const r of rows) {
      try { raws.push(decodeCheckpoint(r.message)); } catch { /* skip corrupt */ }
    }
    return raws;
  } catch { return []; }
  finally { db.close(); }
}

/** Manual /compact: acquire the same in-process compression lock the auto
 *  path uses, run the LLM-summariser, persist the new checkpoint, and clear
 *  any cooldown so the auto path can compact again on the next overflow. */
export async function compactSession(
  sessionId: string,
  prompt?: string,
  onChunk?: (chunk: { type: string; ratio: number }) => void,
): Promise<{ text: string; before: number; after: number }> {
  const { compressionLock } = await import("../core/compression-lock.js");
  const { clearCooldown: _clearCooldown } = await import("../core/compression-state.js");
  const lockHandle = await compressionLock.acquire(sessionId);
  try {
  try {
    const loopCtx = getChatAgent();
    if (!loopCtx) return { text: "Agent not initialized", before: 0, after: 0 };

    const r = readLatestCheckpoint(sessionId);
    const cv = (r?.checkpoint?.channel_values ?? {}) as Record<string, unknown>;
    let msgs: BaseMessage[] = Array.isArray(cv.messages) ? (cv.messages as any[]).map(rebuildMessage).filter((m): m is BaseMessage => m !== null) : [];

    // Fallback: checkpoint empty but archive has history (e.g. after prune).
    if (msgs.length < 4) {
      const archive = (await readArchiveMessages(sessionId)).map(rebuildMessage).filter((m): m is BaseMessage => m !== null);
      if (archive.length >= 4) msgs = archive;
      else return { text: "History too short", before: msgs.length, after: msgs.length };
    }

    const llm = await createLLM(false);
    const modelInfo = (llm as any)?.boundModel ?? (llm as any)?.model ?? (llm as any);
    const window = modelInfo?.model?.contextWindow ?? modelInfo?.contextWindow ?? 0;
    const maxOut = modelInfo?.model?.maxOutputTokens ?? modelInfo?.maxOutputTokens ?? 0;
    const previousSummary = msgs.find((m: any) => m.id === "__compaction_summary__")
      ? stripCompactionMarkers(extractText((msgs.find((m: any) => m.id === "__compaction_summary__") as any).content || ""))
      : undefined;

    // Emit progress chunks — same ramp as compactContext node (0→0.1→0.2→tick→0.95→1)
    onChunk?.({ type: "progress", ratio: 0 });
    onChunk?.({ type: "progress", ratio: 0.1 });
    onChunk?.({ type: "progress", ratio: 0.2 });

    const llmStartedAt = Date.now();
    const rampMs = 8_000;
    const tick = setInterval(() => {
      const elapsed = Date.now() - llmStartedAt;
      onChunk?.({ type: "progress", ratio: Math.min(0.9, 0.2 + (elapsed / rampMs) * 0.7) });
    }, 200);

    let compacted: BaseMessage[] | null;
    try {
      const { repairMessageSequence } = await import("../core/message-filter.js");
      // compactMessages calls `llmCall` directly — it does NOT route through
      // the transport's `prepareMessages` like a normal chat turn does. A
      // typeless content block (streaming residue / checkpoint corruption)
      // reaches the wire and the provider rejects with
      // `400 messages[N].content[M].type`, aborting compaction entirely.
      // Filter typeless blocks inline so the request actually goes out.
      const invoke = (m: BaseMessage[]): Promise<any> =>
        llm.invoke(sanitizeContentBlocks(repairMessageSequence(m)));
      const ccfg = loadConfig().compaction;
      compacted = await compactMessages(
        msgs,
        getCompactPrompt(prompt, previousSummary),
        invoke,
        {
          thresholdTokens: compactionThresholdTokens(window, maxOut, ccfg.threshold),
          contextWindow: window,
          summaryMaxTokens: ccfg.summaryMaxTokens,
          toolOutputTrimChars: ccfg.toolOutputTrimChars,
          tokenCount: countTokens,
        },
      );
    } finally {
      clearInterval(tick);
    }
    onChunk?.({ type: "progress", ratio: 0.95 });

    if (!compacted) return { text: "Nothing to compact", before: msgs.length, after: msgs.length };

    await persistCheckpoint(sessionId, { ...cv, messages: compacted, errors: [] }, { source: "compactSession" });

    // Successful manual compact — clear any cooldown so the auto path
    // can compact again on the next overflow (hermes `force=true` path
    // semantics).
    _clearCooldown(sessionId);

    onChunk?.({ type: "progress", ratio: 1 });
    log.info({ sessionId, before: msgs.length, after: compacted.length }, "Session compacted");
    return { text: `Compacted. ${msgs.length} → ${compacted.length} messages`, before: msgs.length, after: compacted.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error({ sessionId, err: msg }, "compactSession failed");
    return { text: `Compaction failed: ${msg}`, before: 0, after: 0 };
  }
  } finally {
    lockHandle.release();
  }
}

void getMsgType;