/** Per-thread in-flight gate. The exact protocol the LangGraph runner
 *  needs to keep one session's turns, checkpoints, and background
 *  writebacks from racing each other:
 *
 *  - A new chat run aborts the prior live run (so two rapid messages
 *    "take over" instead of producing two parallel turns that double-
 *    charge the LLM and tear down the same checkpoint);
 *  - A background checkpoint write (cron/task delivery, swap-internal
 *    storage) waits for any live run to drain, then claims its own
 *    slot for one synchronous `updateAgentState` — a newer chat run
 *    sees `kind:"write"` and waits rather than tearing the write
 *    down mid-update.
 *
 *  Why a class, not the module-level Map+free-functions that shipped
 *  for v1: the state machine is non-trivial (write-vs-run, the race-
 *  free claim window in `withWriteSlot`, the controller-already-aborted
 *  check) and worth testing independently of the LLM stack. The
 *  hermes-agent equivalent is `agent/core/state.py:TurnGate`; this is
 *  the JS port with LangGraph-shaped abort handling baked in.
 *
 *  Extracted from `src/agents/index.ts` (used to be inline Map +
 *  free functions) so the seam is unit-testable and so future gateways
 *  (per-account, per-cluster) can swap implementations. */

export type InflightKind = 'run' | 'write';

export interface InflightEntry {
  kind: InflightKind;
  controller: AbortController;
  /** Resolves when the entry releases. New writers + `whenIdle` await this. */
  completion: Promise<void>;
  resolve: () => void;
}

export interface AcquiredRun {
  /** Caller-supplied abort signal composed with the internal one. Either
   *  side firing aborts the run. */
  readonly signal: AbortSignal;
  /** Releases the gate entry. Idempotent — won't evict a newer entry that
   *  already superseded this one (the predecessor's release is a no-op
   *  once a successor's controller has replaced it). */
  readonly finish: () => void;
}

export class InflightGate {
  private readonly inflight = new Map<string, InflightEntry>();

  /** True iff any entry (run or write) is held on this thread. */
  has(sid: string): boolean {
    return this.inflight.has(sid);
  }

  /** True iff the live "run" entry is held. Background writes don't count —
   *  they don't own the turn, the run does. cron/task delivery reads this
   *  to decide whether to queue vs run immediately. */
  isRunning(sid: string): boolean {
    return this.inflight.get(sid)?.kind === 'run';
  }

  /** Resolve once no entry is held on `sid`. Re-checks after every
   *  completion in case another run was spawned while awaiting — only a
   *  genuinely idle checkpoint is safe to write without derailing an
   *  in-flight turn. */
  async whenIdle(sid: string): Promise<void> {
    while (this.inflight.has(sid)) {
      await this.inflight.get(sid)!.completion;
    }
  }

  /** Run `fn` while holding a brief exclusive "write" slot. A newer chat
   *  run started during `fn` sees `kind:"write"` and awaits its release.
   *  Used by background cron/task writeback. */
  async withWriteSlot<T>(sid: string, fn: () => Promise<T>): Promise<T> {
    while (true) {
      await this.whenIdle(sid);
      // Re-check after the await — another writer may have slipped in.
      if (this.inflight.has(sid)) continue;
      let resolveDone!: () => void;
      const completion = new Promise<void>((r) => {
        resolveDone = r;
      });
      const entry: InflightEntry = {
        kind: 'write',
        controller: new AbortController(),
        completion,
        resolve: resolveDone,
      };
      this.inflight.set(sid, entry);
      try {
        return await fn();
      } finally {
        this.release(sid, entry);
      }
    }
  }

  /** Acquire the "run" slot. Drains any pending write, aborts any prior
   *  live run, installs a new entry, returns the composed abort signal +
   *  a release callback. */
  async acquireRun(
    sid: string,
    opts?: { callerSignal?: AbortSignal; reentrant?: boolean; gentle?: boolean }
  ): Promise<AcquiredRun> {
    if (opts?.gentle) {
      // Background continuation: wait for ANY held entry (run or write) to
      // drain, never abort. A user turn submitted while we waited acquires
      // normally (non-gentle) and we keep waiting our turn — the "don't
      // interrupt a running task" contract for cron/task result continuations.
      while (this.inflight.has(sid)) {
        await this.inflight.get(sid)!.completion;
      }
    } else if (!opts?.reentrant) {
      while (this.inflight.get(sid)?.kind === 'write') {
        await this.inflight.get(sid)!.completion;
      }
      const prev = this.inflight.get(sid);
      if (prev && prev.kind === 'run' && !prev.controller.signal.aborted) {
        prev.controller.abort();
      }
    }
    const controller = new AbortController();
    let resolveDone!: () => void;
    const completion = new Promise<void>((r) => {
      resolveDone = r;
    });
    const entry: InflightEntry = { kind: 'run', controller, completion, resolve: resolveDone };
    this.inflight.set(sid, entry);
    const callerSignal = opts?.callerSignal;
    const signal =
      callerSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([callerSignal, controller.signal])
        : controller.signal;
    return {
      signal,
      finish: () => this.release(sid, entry),
    };
  }

  private release(sid: string, entry: InflightEntry): void {
    const cur = this.inflight.get(sid);
    if (cur?.controller === entry.controller) this.inflight.delete(sid);
    entry.resolve();
  }
}
