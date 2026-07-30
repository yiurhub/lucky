/** Per-session compression lock.
 *
 *  Hermes centers `compress_context` on a SQLite-backed lock keyed on the
 *  session id so a parent agent and its background-review fork can't both
 *  compact the same session. Lucky has no background-review fork and runs
 *  one process per session, so an in-process `AsyncMutex` keyed by
 *  `sessionId` is sufficient — crashed processes leave no stale lock
 *  because the lock is purely in-memory.
 *
 *  Acquire at the start of `compactContext`; release in `finally`. A
 *  second concurrent request chains on the first's promise; when the
 *  first releases, the second acquires the lock and proceeds.
 *
 *  Pause/resume of in-flight work is implicit at the turn boundary:
 *  `compactContext` runs after `callModel`/`tools` settle (gated by
 *  `metadata.needsCompaction` set in `reviewOutput`), so no tool is in
 *  flight when compaction acquires the lock — the loop just proceeds to
 *  the next turn once the lock is released. */
export interface CompressionLockHandle {
  release: () => void;
}

export interface CompressionLock {
  acquire: (sessionId: string) => Promise<CompressionLockHandle>;
}

class InProcessCompressionLock implements CompressionLock {
  /** Tail of the chain per session — acquiring replaces the tail with a
   *  promise that resolves only after the previous holder releases. */
  private readonly tails = new Map<string, Promise<void>>();

  async acquire(sessionId: string): Promise<CompressionLockHandle> {
    const prev = this.tails.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    this.tails.set(sessionId, prev.then(() => next));
    await prev;
    return {
      release: () => {
        release();
        // Drop the tail once it resolves — Map growth is bounded by the
        // number of distinct session ids that ever compacted, which is
        // small in practice. /new or session-end explicitly calls reset().
        if (this.tails.get(sessionId) === prev.then(() => next)) this.tails.delete(sessionId);
      },
    };
  }
}

export const compressionLock: CompressionLock = new InProcessCompressionLock();
