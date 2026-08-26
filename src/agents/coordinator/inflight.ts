/** Inflight gate wrappers — per-thread concurrency control + idle waits +
 *  write-slot for background writers. The actual `InflightGate` lives in
 *  `runtime/inflight-gate.ts`; this file is the legacy re-export surface
 *  the call sites already use (cron/task writeback, registry meta). */
import { InflightGate } from '../runtime/inflight-gate.js';

const inflight = new InflightGate();

/** Resolve once no run is live on `sid`. Re-checks after each completion
 *  settles so a run spawned while awaiting is also waited out — only a
 *  genuinely idle checkpoint is safe to write without derailing the
 *  in-flight turn. */
export function whenSessionIdle(sid: string): Promise<void> {
  return inflight.whenIdle(sid);
}

/** True iff `sid` has an active LLM call in flight. Background writers
 *  (`kind:"write"`) don't count — they don't own the turn, the live run does.
 *  Used by cron/task delivery to gate continuation: firing invoke while a run
 *  is live would race the existing turn's checkpoint. */
export function isSessionRunning(sid: string): boolean {
  return inflight.isRunning(sid);
}

/** Run `fn` while holding a brief exclusive "write" slot on `sid`, so a turn
 *  starting concurrently waits for the write instead of racing the same
 *  checkpoint. Used by background cron/task result writeback: it waits for any
 *  live run to drain, then claims the slot — the idle re-check to `inflight.set`
 *  spans no `await`, so no turn can slip into that gap, and once the write entry
 *  is set a new runMessage sees `kind:"write"` and waits for it to finish. */
export function withSessionWriteSlot<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  return inflight.withWriteSlot(sid, fn);
}

export { inflight };
