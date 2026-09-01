/** State inspection (getAgentState, getAgentStateHistory, updateAgentState).
 *  These wrap the standalone checkpoint helpers with the live-merge
 *  semantics LangGraph's updateState used to provide. */
import type { BaseMessage } from '@langchain/core/messages';
import {
  persistCheckpoint,
  readLatestCheckpoint,
  readCheckpointHistory,
  dshOwnsTranscript,
} from '../checkpoint/index.js';
import { rebuildMessage } from '../graph/types.js';
import { applyMessagesReducer } from './reducer.js';
import logger from '@/utils/logger.js';
import { dshContextMessages } from '@/dsh/read.js';
import { inflateMessages } from '@/services/session/blobs.js';

const log = logger('agent-state');

export async function getAgentState(sessionId: string) {
  // dsh-first: the session log is the context's source of truth once the host
  // is up (checkpoint writes are gated off for dsh-owned sessions, so the
  // checkpoint would go stale). Sessions with no dsh records — legacy ones —
  // keep reading the checkpoint.
  const dshMsgs = await dshContextMessages(sessionId).catch(() => null);
  if (dshMsgs) {
    return {
      values: { messages: dshMsgs },
      next: [],
      tasks: [],
      config: { configurable: { thread_id: sessionId } },
      metadata: undefined,
    };
  }
  const r = readLatestCheckpoint(sessionId);
  if (!r) return undefined;
  const cv = (r.checkpoint?.channel_values ?? {}) as Record<string, unknown>;
  // Guard: a corrupted checkpoint can leave channel_values.messages as a
  // non-array. Normalize to [] so every caller can safely iterate.
  if (cv.messages && !Array.isArray(cv.messages)) cv.messages = [];
  // Revive the lc-serialised message dicts back to live BaseMessage instances
  // so callers that read `.id` / `.content` / `_getType()` (compact, fork seed,
  // the chat state route) see the same shape the graph used to coerce on read.
  // Inflate first, on the raw dict form: externalised blobs (oversized tool
  // output, images) are stored as BlobRef strings and must be rehydrated to
  // real content before the LLM reads them, else the model sees the ref marker.
  if (Array.isArray(cv.messages)) {
    const inflated = await inflateMessages(sessionId, cv.messages as unknown[]);
    cv.messages = inflated.map(rebuildMessage).filter(Boolean);
  }
  return { values: cv, next: [], tasks: [], config: { configurable: { thread_id: sessionId } }, metadata: r.metadata };
}

export async function getAgentStateHistory(sessionId: string, limit?: number) {
  // `pruneOldCheckpoints` keeps only KEEP_RECENT_CHECKPOINTS (1) row, so the
  // lineage is at most one entry — the same shape the graph exposed, since it
  // pruned on every put. `limit` stays optional so a caller can cap explicitly.
  return readCheckpointHistory(sessionId, limit).map((r) => ({
    values: r.checkpoint?.channel_values ?? {},
    next: [],
    config: { configurable: { thread_id: sessionId, checkpoint_id: r.checkpoint_id } },
    metadata: r.metadata,
  }));
}

export async function updateAgentState(sessionId: string, values: Record<string, unknown>, asNode?: string) {
  // dsh-owned transcripts no longer checkpoint, so message mutations riding
  // this path (renderer edit/delete via RemoveMessage, replay seeding) would
  // merge into a stale row nobody reads. Contained loud no-op until the
  // surface-replace bridge lands; fork/task seeding onto fresh (twin-less)
  // sessions still takes the checkpoint path below.
  if (await dshOwnsTranscript(sessionId)) {
    log.warn({ sid: sessionId }, 'updateAgentState on dsh-owned session — bridge pending, update dropped');
    return { values: (await getAgentState(sessionId))?.values ?? {} };
  }
  // Merge `values` onto the latest checkpoint's channel_values the way
  // LangGraph's updateState did: the messages channel runs through the reducer
  // (RemoveMessage drops, replace-by-id, append); errors append; metadata
  // merges; everything else is last-write-wins. Then persist a fresh row so
  // reads + the archive + FTS stay current.
  const r = readLatestCheckpoint(sessionId);
  const cv: Record<string, unknown> = { ...(r?.checkpoint?.channel_values ?? {}) };
  for (const [k, v] of Object.entries(values)) {
    if (k === 'messages')
      {cv.messages = applyMessagesReducer(
        Array.isArray(cv.messages) ? (cv.messages as BaseMessage[]) : [],
        v as BaseMessage[]
      );}
    else if (k === 'errors') cv.errors = [...((cv.errors as any[]) ?? []), ...(Array.isArray(v) ? v : [])];
    else if (k === 'metadata')
      {cv.metadata = { ...((cv.metadata as Record<string, unknown>) ?? {}), ...(v as Record<string, unknown>) };}
    else cv[k] = v;
  }
  await persistCheckpoint(sessionId, cv, { source: 'updateState', asNode });
  return { values: cv };
}
