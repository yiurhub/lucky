import { InflightGate } from "../runtime/inflight-gate.mjs";
//#region src/agents/coordinator/inflight.ts
/** Inflight gate wrappers — per-thread concurrency control + idle waits +
*  write-slot for background writers. The actual `InflightGate` lives in
*  `runtime/inflight-gate.ts`; this file is the legacy re-export surface
*  the call sites already use (cron/task writeback, registry meta). */
const inflight = new InflightGate();
/** Run `fn` while holding a brief exclusive "write" slot on `sid`, so a turn
*  starting concurrently waits for the write instead of racing the same
*  checkpoint. Used by background cron/task result writeback: it waits for any
*  live run to drain, then claims the slot — the idle re-check to `inflight.set`
*  spans no `await`, so no turn can slip into that gap, and once the write entry
*  is set a new runMessage sees `kind:"write"` and waits for it to finish. */
function withSessionWriteSlot(sid, fn) {
	return inflight.withWriteSlot(sid, fn);
}
//#endregion
export { inflight, withSessionWriteSlot };
