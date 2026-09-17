/** Liveness policy for the embedded dsh host. Kept apart from host.ts so the
 *  give-up rule is checkable without booting (importing the host drags the
 *  process logger, whose pino exit hook kills the test runner). */

/** Liveness probe cadence, and how many consecutive misses mean "gone". */
export const PROBE_INTERVAL_MS = 5_000;
export const PROBE_FAILS = 3;
/** Restarts tried back-to-back before the supervisor stands down. */
export const MAX_ATTEMPTS = 3;

export interface ProbeStep {
  fails: number;
  action: 'wait' | 'restart' | 'giveup';
}

/** One watchdog step: probe result + counters → the next counters and what to
 *  do about it. An answering host clears the miss counter; misses accumulate
 *  until they mean a restart, and a restart budget that is already spent means
 *  standing down rather than killing lucky. */
export function probeStep(alive: boolean, fails: number, attempts: number): ProbeStep {
  if (alive) return { fails: 0, action: 'wait' };
  const missed = fails + 1;
  if (missed < PROBE_FAILS) return { fails: missed, action: 'wait' };
  return { fails: 0, action: attempts >= MAX_ATTEMPTS ? 'giveup' : 'restart' };
}
