/** Suspended-turn registry + park helper. The loop parks on a deferred
 *  promise at every approval/ask site; `pipeTurn` registers the suspended
 *  generator here and `resumeTurn` resolves it back. The map is in-memory
 *  only — process restart drops parked turns, and a stale resume after
 *  restart returns `null` so the renderer can surface a fresh error. */
import type { ResumeValue, Suspended, ParkSignal } from './types.js';
import { markTurnInFlight } from '@/services/session/index.js';

const suspended = new Map<string, Suspended>();

export function hasSuspendedTurn(sid: string): boolean {
  return suspended.has(sid);
}

/** Drop a parked turn (new message supersedes a pending approval, or abort).
 *  Resolving with `undefined` unblocks the loop's `await`, which its abort
 *  branch treats as "end the turn". */
export function abortSuspendedTurn(sid: string): void {
  const s = suspended.get(sid);
  if (!s) return;
  suspended.delete(sid);
  s.resolve(undefined);
}

/** Pop a parked turn for the resume path. */
export function takeSuspended(sid: string): Suspended | undefined {
  const s = suspended.get(sid);
  if (s) suspended.delete(sid);
  return s;
}

/** Register a parked turn. Called by `pipeTurn` right before yielding the
 *  client-facing interrupt; `resumeTurn` calls `takeSuspended` to consume.
 *  Also refreshes the in-flight marker reason so a restart while an approval
 *  is pending surfaces an accurate recovery note. */
export function registerSuspended(sid: string, s: Suspended): void {
  suspended.set(sid, s);
  void markTurnInFlight(sid, 'approval-pending');
}

function createDeferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function park(approvals: ParkSignal['approvals']): {
  promise: Promise<ResumeValue | undefined>;
  signal: ParkSignal;
} {
  const { promise, resolve } = createDeferred<ResumeValue | undefined>();
  return { promise, signal: { __park: true, resolve, promise, approvals } };
}
