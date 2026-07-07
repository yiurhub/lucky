import { useSyncExternalStore } from "react";

/** Live stream chunks from nested sub-agents (the `task` tool), held outside
 *  React so the SUBAGENT_STREAM bus handler can append on the worker tick the
 *  chunk arrives and the inline `SubAgentCard` re-renders without per-frame
 *  polling — same external-store idiom as `phase-store.ts`, but keyed by the
 *  parent's `task` tool-call id so several sub-agents can stream concurrently.
 *
 *  Each append swaps the array for a fresh one (immutable) so
 *  `useSyncExternalStore`'s `Object.is` change check fires exactly once per
 *  chunk; a single cached `EMPTY` keeps the no-entry snapshot reference-stable
 *  so cards with nothing to render don't thrash. */
const chunksByToolCallId = new Map<string, any[]>();
// Shared empty sentinel — returned for tool-call ids with no stream yet so
// `Object.is` sees a stable reference and skips no-op re-renders. Never
// mutated: appends always build a fresh array.
const EMPTY: any[] = [];
const listeners = new Set<() => void>();
const notify = (): void => { for (const l of listeners) l(); };

/** Append a sub-agent stream chunk under a parent `task` tool-call id. */
export function appendSubagentChunk(toolCallId: string, chunk: any): void {
  const prev = chunksByToolCallId.get(toolCallId) ?? EMPTY;
  const next = prev === EMPTY ? [chunk] : [...prev, chunk];
  chunksByToolCallId.set(toolCallId, next);
  notify();
}

export function subscribeSubagent(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Reference-stable snapshot: returns the cached array if present, the shared
 *  `EMPTY` otherwise — never a fresh `[]`, so `Object.is` short-circuits. */
export function getSubagentChunks(toolCallId: string): any[] {
  return chunksByToolCallId.get(toolCallId) ?? EMPTY;
}

/** Subscribe to a single sub-agent's live chunk stream. Re-renders only when a
 *  new chunk lands under that exact tool-call id. */
export function useSubagentChunks(toolCallId: string): any[] {
  return useSyncExternalStore(
    subscribeSubagent,
    () => getSubagentChunks(toolCallId),
  );
}
