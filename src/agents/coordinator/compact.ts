/** Manual `/compact` + archive fallback, converging on `compactMessages`
 *  from the graph module. Pre-turn auto-compaction lives in the turn loop
 *  (`query/preflight.ts` — Hermes preflight parity) — the old fixed-85%
 *  gateway hygiene was deleted: it compacted the PERSISTED checkpoint one
 *  turn behind the in-memory state the loop actually runs on. */
import { HumanMessage, type BaseMessage } from '@langchain/core/messages';
import logger from '@/utils/logger.js';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { existsSync } from 'fs';
import { getLuckyDir, loadConfig } from '@/config/index.js';
import { sanitizeContentBlocks } from '../core/message-filter.js';
import { getCompactPrompt } from '../core/prompt.js';
import { compactionThresholdTokens, SUMMARY_END_MARKER } from '../core/compression-constants.js';
import {
  compactMessages,
  extractText,
  getMsgType,
  rebuildMessage,
  stripCompactionMarkers,
  buildStaticFallbackSummary,
  estimateTokens,
} from '../graph/index.js';
import { reattachFiles } from '../query/compact.js';
import { countTokens } from '@/utils/token/count.js';
import { persistCheckpoint, decodeCheckpoint, readLatestCheckpoint } from '../checkpoint/index.js';
import { createLLM } from '../factory/llm.js';

const log = logger('agent');

/** Read raw BaseMessage[] from the archive SQLite — used when the checkpoint
 *  is empty (e.g. after prune) but the archive has history. */
export async function readArchiveMessages(sessionId: string): Promise<BaseMessage[]> {
  const dbPath = join(getLuckyDir(), 'sessions', sessionId, 'checkpoints.db');
  if (!existsSync(dbPath)) return [];
  const mod = await import('better-sqlite3');
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare(`SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`)
      .all(sessionId) as Array<{ message: Buffer | string }>;
    const raws: BaseMessage[] = [];
    for (const r of rows) {
      try {
        raws.push(decodeCheckpoint(r.message));
      } catch {
        /* skip corrupt */
      }
    }
    return raws;
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** Manual /compact: acquire the same in-process compression lock the auto
 *  path uses, run the LLM-summariser, persist the new checkpoint, and clear
 *  any cooldown so the auto path can compact again on the next overflow.
 *  `slashText` (e.g. "/compact focus on tests") is appended to the compacted
 *  list before persist — CC appends the slash-command messages to
 *  `messagesToKeep` so the transcript keeps the user's command line. */
export async function compactSession(
  sessionId: string,
  prompt?: string,
  onChunk?: (chunk: { type: string; ratio: number }) => void,
  slashText?: string
): Promise<{ text: string; before: number; after: number }> {
  const { compressionLock } = await import('../core/compression-lock.js');
  const { clearCooldown: _clearCooldown, clearFailureCooldown } = await import('../core/compression-state.js');
  const lockHandle = await compressionLock.acquire(sessionId);
  try {
    try {
      // dsh-owned transcript: the log is authoritative — hydrate the message
      // window from its surface view and commit the result through the
      // compaction bridge at the tail (the checkpoint flow below is the
      // legacy store's path).
      const { dshOwnsTranscript } = await import('../checkpoint/index.js');
      const dshOwned = await dshOwnsTranscript(sessionId);
      // Hermes `compress(force=True)` parity: manual /compact clears the
      // summary-failure cooldown BEFORE running so it retries immediately
      // after an auto-compact abort (auth/network flags stay — a successful
      // summary clears them, hermes #29559).
      clearFailureCooldown(sessionId);
      let cv: Record<string, unknown> = {};
      let msgs: BaseMessage[];
      if (dshOwned) {
        const { getAgentState } = await import('./state.js');
        const st = await getAgentState(sessionId);
        msgs = (((st?.values as Record<string, unknown> | undefined)?.messages as BaseMessage[]) ?? []).filter(Boolean);
        if (msgs.length < 4) return { text: 'Not enough messages to compact.', before: msgs.length, after: msgs.length };
      } else {
        const r = readLatestCheckpoint(sessionId);
        cv = (r?.checkpoint?.channel_values ?? {}) as Record<string, unknown>;
        msgs = Array.isArray(cv.messages)
          ? (cv.messages as any[]).map(rebuildMessage).filter((m): m is BaseMessage => m !== null)
          : [];

        // Fallback: checkpoint empty but archive has history (e.g. after prune).
        if (msgs.length < 4) {
          const archive = (await readArchiveMessages(sessionId))
            .map(rebuildMessage)
            .filter((m): m is BaseMessage => m !== null);
          if (archive.length >= 4) msgs = archive;
          else return { text: 'Not enough messages to compact.', before: msgs.length, after: msgs.length };
        }
      }

      // Build the summariser LLM fresh (same resolver turns use) — respects the
      // session's model override. The old `getChatAgent()` guard here was dead:
      // `setChatAgent` is never called anywhere, so it always returned null and
      // blocked every `/compact` with "Agent not initialized".
      const llm = await createLLM(false, sessionId);
      const modelInfo = (llm as any)?.boundModel ?? (llm as any)?.model ?? (llm as any);
      const window = modelInfo?.model?.contextWindow ?? modelInfo?.contextWindow ?? 0;
      const maxOut = modelInfo?.model?.maxOutputTokens ?? modelInfo?.maxOutputTokens ?? 0;
      const previousSummary = msgs.find((m: any) => m.id === '__compaction_summary__')
        ? stripCompactionMarkers(
            extractText((msgs.find((m: any) => m.id === '__compaction_summary__') as any).content || '')
          )
        : dshOwned
          ? // A prior compaction's replacement checkpoint rides the surface as
            // a plain user message — recover its summary for the incremental
            // merge input the summarizer prompt expects.
            (await import('@/dsh/compaction.js')).stripCheckpointFraming(
              extractText(
                (msgs.find((m: any) => String(extractText(m.content ?? '')).includes('<compacted-summary>')) as any)
                  ?.content || ''
              )
            ) ?? undefined
          : undefined;

      // Emit progress chunks — same ramp as compactContext node (0→0.1→0.2→tick→0.95→1)
      onChunk?.({ type: 'progress', ratio: 0 });
      onChunk?.({ type: 'progress', ratio: 0.1 });
      onChunk?.({ type: 'progress', ratio: 0.2 });

      const llmStartedAt = Date.now();
      const rampMs = 8_000;
      const tick = setInterval(() => {
        const elapsed = Date.now() - llmStartedAt;
        onChunk?.({ type: 'progress', ratio: Math.min(0.9, 0.2 + (elapsed / rampMs) * 0.7) });
      }, 200);

      let compacted: BaseMessage[] | null;
      try {
        const { repairMessageSequence } = await import('../core/message-filter.js');
        const { invokeWithPTLRetry } = await import('../core/compact-ptl.js');
        // compactMessages calls `llmCall` directly — it does NOT route through
        // the transport's `prepareMessages` like a normal chat turn does. A
        // typeless content block (streaming residue / checkpoint corruption)
        // reaches the wire and the provider rejects with
        // `400 messages[N].content[M].type`, aborting compaction entirely.
        // Filter typeless blocks inline so the request actually goes out.
        // CC prompt-too-long retry ladder wraps the call (compact-ptl.ts).
        const invoke = (m: BaseMessage[]): Promise<any> =>
          invokeWithPTLRetry(m, (mm) => llm.invoke(sanitizeContentBlocks(repairMessageSequence(mm))));
        const ccfg = loadConfig().compaction;
        compacted = await compactMessages(msgs, getCompactPrompt(prompt, previousSummary), invoke, {
          thresholdTokens: compactionThresholdTokens(window, maxOut, ccfg.threshold),
          contextWindow: window,
          summaryMaxTokens: ccfg.summaryMaxTokens,
          toolOutputTrimChars: ccfg.toolOutputTrimChars,
          tokenCount: countTokens,
          // Manual /compact forces summarization regardless of the auto
          // threshold (CC parity) — see graph/compact.ts `force`.
          force: true,
        });
      } finally {
        clearInterval(tick);
      }
      onChunk?.({ type: 'progress', ratio: 0.95 });

      if (!compacted) {
        // The summariser LLM call failed (or hit the tool-loop guard). Fall back
        // to a deterministic digest so the command still shrinks context — same
        // static-fallback the auto path uses (query/compact.ts), CC parity.
        const ccfg = loadConfig().compaction;
        const tail = keepRecentByTokens(msgs, ccfg.keepRecentTokens);
        compacted = [
          new HumanMessage({
            content: `${buildStaticFallbackSummary(msgs)}\n\n${SUMMARY_END_MARKER}`,
            id: '__compaction_summary__',
            additional_kwargs: {
              kind: 'compaction_summary',
              before: msgs.length,
              after: tail.length + 1,
              summarized: msgs.length - tail.length,
            } as any,
          }),
          ...tail,
        ];
      }

      // CC `processSlashCommand` compact parity: the slash-command messages are
      // kept in the post-compact transcript (user's "/compact …" line follows
      // the summary, so scrollback shows what ran).
      const withSlash = slashText
        ? [
            ...compacted,
            new HumanMessage({
              content: slashText,
              id: crypto.randomUUID(),
              additional_kwargs: { createdAt: Date.now() } as any,
            }),
          ]
        : compacted;

      if (dshOwned) {
        // Commit as an upstream compaction transaction on the dsh log — the
        // only durable store this session has. The kept tail's message ids
        // define the span; everything before them is shadowed.
        const { commitDshCompaction } = await import('@/dsh/compaction.js');
        const summaryMsg = compacted.find((m: any) => m.id === '__compaction_summary__');
        const summaryText = summaryMsg ? stripCompactionMarkers(extractText((summaryMsg as any).content || '')) : '';
        const keepIds = new Set(
          compacted
            .filter((m: any) => m.id && m.id !== '__compaction_summary__')
            .map((m: any) => String(m.id))
        );
        const result = await commitDshCompaction(sessionId, {
          summaryText,
          keepIds,
          provider: modelInfo?.provider ?? 'lucky',
          model: modelInfo?.model?.id ?? '',
        });
        _clearCooldown(sessionId);
        onChunk?.({ type: 'progress', ratio: 1 });
        if (!result.committed) {
          return { text: `Compaction failed: ${result.reason}`, before: msgs.length, after: msgs.length };
        }
        log.info({ sessionId, shadowed: result.shadowed, kept: result.kept }, 'Session compacted (dsh log)');
        return {
          text: `Compacted. ${msgs.length} → ${result.kept} messages`,
          before: msgs.length,
          after: result.kept ?? 0,
        };
      }

      // CC `createPostCompactFileAttachments` parity: re-attach recently-read
      // files (+ plan reference) after compaction so the model keeps context
      // and the UI shows the CC reads tree.
      const finalMessages = await reattachFiles(sessionId, withSlash);

      await persistCheckpoint(sessionId, { ...cv, messages: finalMessages, errors: [] }, { source: 'compactSession' });

      // Successful manual compact — clear any cooldown so the auto path
      // can compact again on the next overflow (hermes `force=true` path
      // semantics).
      _clearCooldown(sessionId);

      onChunk?.({ type: 'progress', ratio: 1 });
      log.info({ sessionId, before: msgs.length, after: finalMessages.length }, 'Session compacted');
      return {
        text: `Compacted. ${msgs.length} → ${finalMessages.length} messages`,
        before: msgs.length,
        after: finalMessages.length,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error({ sessionId, err: msg }, 'compactSession failed');
      return { text: `Compaction failed: ${msg}`, before: 0, after: 0 };
    }
  } finally {
    lockHandle.release();
  }
}

/** Token-budgeted recent tail — mirrors `query/compact.ts`'s
 *  `keepRecentByTokensLocal` so the static-fallback path keeps the same recent
 *  slice the auto path keeps. */
function keepRecentByTokens(msgs: BaseMessage[], tokenBudget: number): BaseMessage[] {
  return estimateTokens(msgs) <= tokenBudget ? msgs : msgs.slice(Math.floor(msgs.length / 2));
}

void getMsgType;
