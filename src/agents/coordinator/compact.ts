/** Manual `/compact` + archive fallback, converging on `compactMessages`
 *  from the graph module. Pre-turn auto-compaction lives in the turn loop
 *  (`query/preflight.ts` — Hermes preflight parity) — the old fixed-85%
 *  gateway hygiene was deleted: it compacted the PERSISTED checkpoint one
 *  turn behind the in-memory state the loop actually runs on. */
import type { BaseMessage } from "@langchain/core/messages";
import logger from "@/utils/logger.js";
import { join } from "path";
import { existsSync } from "fs";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { sanitizeContentBlocks } from "../core/message-filter.js";
import { getCompactPrompt } from "../core/prompt.js";
import { compactionThresholdTokens } from "../core/compression-constants.js";
import { compactMessages, extractText, getMsgType, rebuildMessage, stripCompactionMarkers } from "../graph/index.js";
import { countTokens } from "@/utils/token/count.js";
import { persistCheckpoint, decodeCheckpoint, readLatestCheckpoint } from "../checkpoint/index.js";
import { createLLM } from "../factory/llm.js";
import { getChatAgent } from "../factory/init.js";

const log = logger("agent");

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