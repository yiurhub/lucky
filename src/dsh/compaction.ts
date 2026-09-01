/** Compaction bridge: commit lucky's /compact result as an upstream
 *  compaction transaction on the dsh log (the dsh-owned session's only
 *  durable store). Mirrors dsh-compaction-basic's manual shape — start
 *  (turn:null) → summary (log-only, shadow bookkeeping) → replacement
 *  user/message ({op:'replace'} over the shadowed span) → end — using the
 *  upstream pure helpers (CompactionId, tool pairing, checkpoint source)
 *  rather than reimplementing them. The span is chosen by message-id: every
 *  surface node NOT in lucky's kept tail is shadowed, boundaries verified
 *  tool-pairing balanced (extending forward shadows more, never less).
 *
 *  Deviation from upstream, noted: shadowedTokenCount uses lucky's BPE
 *  estimator over the span's text (upstream bills its token meter); the
 *  framed-summary-smaller-than-shadow check keeps the same semantics. */
import { randomUUID } from 'node:crypto';
import {
  CompactionId,
  compactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction';
import type { Session, SessionEvent, SurfaceEvent } from '@deepseek-ai/dsh-session';
import { createMessage } from '@deepseek-ai/dsh-llm';
import { getDshSession, flushDshTwin } from './loop.js';
import { invalidateDshReads } from './read.js';
import { estimateTokens } from '@/services/session/types.js';
import logger from '../utils/logger.js';

const log = logger('dsh-compaction');

/** Upstream protocol literals (dsh-compaction-basic) — byte-parity framing
 *  for the replacement checkpoint message. */
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.';
const SUMMARY_OPEN_TAG = '<compacted-summary>';
const SUMMARY_CLOSE_TAG = '</compacted-summary>';

export interface DshCompactionInput {
  /** The summarizer's plain-text summary. */
  summaryText: string;
  /** Message ids lucky's compaction kept (its post-compact tail). Every
   *  current surface node outside this set is shadowed. */
  keepIds: ReadonlySet<string>;
  /** Route provenance for the summary record. */
  provider: string;
  model: string;
}

export interface DshCompactionResult {
  committed: boolean;
  reason?: string;
  shadowed?: number;
  kept?: number;
}

/** One current-surface node during the span walk. */
interface SurfaceNode {
  seq: number;
  messageId: string;
  text: string;
}

/** The session's CURRENT surface: every surface-typed event projected
 *  forward, with each replace user/message dropping the span it shadows
 *  before joining. `isAppendSurfaceEvent` alone would skip replace events
 *  (they are not append-origin) and resurrect shadowed nodes on a second
 *  compaction — hence the type-based enumeration. */
function currentSurface(session: Session): SurfaceNode[] {
  const out: SurfaceNode[] = [];
  for (const raw of session.events as SessionEvent[]) {
    const ev = raw as SurfaceEvent;
    if (ev.type !== 'user/message' && ev.type !== 'assistant/message' && ev.type !== 'tool/result') continue;
    const op = (raw as { surfaceOp?: { op: 'replace'; start: number; end: number } | 'append' }).surfaceOp;
    if (op !== undefined && op !== 'append') {
      const { start, end } = op;
      for (let i = out.length - 1; i >= 0; i--) {
        if (out[i].seq >= start && out[i].seq <= end) out.splice(i, 1);
      }
    }
    out.push({ seq: ev.seq, messageId: surfaceMessageId(ev), text: surfaceText(ev) });
  }
  return out;
}

/** A surface event's message id (the id readers and lucky's hydration see). */
function surfaceMessageId(ev: SurfaceEvent): string {
  return ev.type === 'user/message' ? String(ev.data.id) : String(ev.data.message.id);
}

/** A surface node's BPE-billable text (user/assistant prose + reasoning,
 *  tool result payload). */
function surfaceText(ev: SurfaceEvent): string {
  switch (ev.type) {
    case 'user/message': {
      // Upstream surface shape: the event data IS the message (no wrapper).
      return ev.data.content
        .map((b: { type: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : ''))
        .join('');
    }
    case 'assistant/message': {
      return ev.data.message.content
        .map((b: { type: string; text?: string }) =>
          b.type === 'text' || b.type === 'reasoning' ? (b.text ?? '') : ''
        )
        .join('');
    }
    case 'tool/result': {
      const block = ev.data.message.content[0];
      return block?.type === 'tool-result'
        ? block.content.map((b: { type: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : '')).join('')
        : '';
    }
    default:
      return '';
  }
}

/** Commit one compaction transaction. Contained: any failure appends the
 *  close marker with the error (upstream's exactly-once close) and returns
 *  `committed:false` — the chat path never throws from here. */
export async function commitDshCompaction(sid: string, input: DshCompactionInput): Promise<DshCompactionResult> {
  const session = getDshSession(sid);
  if (!session) return { committed: false, reason: 'no live dsh twin' };
  const surface = currentSurface(session);
  if (surface.length === 0) return { committed: false, reason: 'empty surface' };

  // Span = leading run of nodes whose message ids are NOT in the kept tail.
  // A kept id earlier than a shadowed one would mean lucky's split is not a
  // suffix — shadow everything before the first kept node instead of
  // interleaving (shadowing more is always a valid target).
  const firstKept = surface.findIndex((n) => input.keepIds.has(n.messageId));
  const splitAt = firstKept === -1 ? surface.length : firstKept;
  if (splitAt === 0) return { committed: false, reason: 'nothing to shadow (tail keeps everything)' };
  let span = surface.slice(0, splitAt);

  // Tool-pairing balance at the end cut: extend forward (shadowing more)
  // until the trailing cut answers every tool call it opens.
  try {
    while (!toolPairingBalancedAfter(session, span[span.length - 1].seq)) {
      const next = surface[span.length];
      if (!next) break;
      span = surface.slice(0, span.length + 1);
    }
    if (!toolPairingBalancedBefore(session, span[0].seq)) {
      return { committed: false, reason: 'unbalanced span start' };
    }
  } catch (e) {
    return { committed: false, reason: `span balance check failed: ${(e as Error).message}` };
  }

  const start = span[0].seq;
  const end = span[span.length - 1].seq;
  const shadowedSeqs = span.map((n) => n.seq);
  const shadowedTokenCount = span.reduce((total, n) => total + estimateTokens(n.text), 0);

  const compactionId = CompactionId(randomUUID());
  const lifecycle = { compactionId, turn: null };
  const append = (type: string, data: unknown, surfaceOpts?: unknown): { seq: number } =>
    (session as unknown as { append(t: string, d: unknown, s?: unknown): { seq: number } }).append(
      type,
      data,
      surfaceOpts
    );

  const summaryBlocks = [{ type: 'text', text: input.summaryText }];
  const framed = [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summaryBlocks,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
  ];

  try {
    const startEvent = append('compaction/start', lifecycle);
    // Upstream's framed-summary-must-be-smaller gate, over the same BPE
    // estimator the token count uses.
    const framedTokens = estimateTokens(framed.map((b) => b.text).join(''));
    if (framedTokens >= shadowedTokenCount) {
      append('compaction/end', {
        ...lifecycle,
        error: {
          message: `summary is not smaller than the shadowed content (${framedTokens} >= ${shadowedTokenCount})`,
          code: 'UNKNOWN',
        },
      });
      return { committed: false, reason: 'summary not smaller than shadowed content' };
    }
    const summaryEvent = append('compaction/summary', {
      compactionId,
      summary: summaryBlocks,
      shadowedRange: { start, end },
      shadowedSeqs,
      shadowedTokenCount,
      provider: input.provider,
      model: input.model,
    });
    const checkpointMessage = createMessage({
      role: 'user',
      content: framed,
      source: compactCheckpointSource(compactionId),
    } as Parameters<typeof createMessage>[0]);
    append('user/message', checkpointMessage, {
      surfaceOp: { op: 'replace' as const, start, end },
      sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
    });
    append('compaction/end', lifecycle);
  } catch (e) {
    // Exactly-once close on the failure path (upstream parity).
    try {
      append('compaction/end', {
        ...lifecycle,
        error: { message: (e as Error).message ?? String(e), code: 'UNKNOWN' },
      });
    } catch {
      /* close marker itself failed — nothing more to do */
    }
    log.warn({ err: (e as Error).message, sid }, 'dsh compaction commit failed');
    return { committed: false, reason: (e as Error).message ?? String(e) };
  }

  invalidateDshReads(sid);
  flushDshTwin(sid);
  return { committed: true, shadowed: span.length, kept: surface.length - span.length };
}

/** The framed checkpoint text a surface node carries, stripped back to the
 *  bare summary (for lucky's incremental previousSummary input on a second
 *  compaction). Null when the text carries no dsh framing. */
export function stripCheckpointFraming(text: string): string | null {
  if (!text.includes(SUMMARY_OPEN_TAG)) return null;
  const inner = text.slice(
    text.indexOf(SUMMARY_OPEN_TAG) + SUMMARY_OPEN_TAG.length,
    text.lastIndexOf(SUMMARY_CLOSE_TAG)
  );
  return inner.trim();
}
