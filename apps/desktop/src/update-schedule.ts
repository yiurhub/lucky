/** Ordinary feed polling for the update coordinator (dsh desktop's
 *  `update-schedule`): one completion-based deadline shared by the periodic
 *  check, the launch check and a resumed check, with exponential backoff on a
 *  failed check and jitter so a fleet does not poll in lockstep. */

import type { DesktopUpdateState } from '@lucky/contracts/update.js'
import type { DesktopUpdateCoordinator } from './update-coordinator.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('update-schedule')

/** Validated polling delays; maxBackoffMs caps the final randomized delay. */
export interface UpdateScheduleConfig {
  readonly intervalMs: number
  readonly maxBackoffMs: number
  readonly jitter: number
}

/**
 * Resolve update polling settings.
 * @param env - Desktop process environment.
 * @returns Validated durations and fractional jitter.
 */
export function resolveUpdateScheduleConfig(env: NodeJS.ProcessEnv): UpdateScheduleConfig {
  function duration(name: string, fallback: number): number {
    const value = Number(env[name] ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1_000 || value > 2_147_483_647) {
      throw new Error(`${name} must be an integer from 1000 through 2147483647`)
    }
    return value
  }
  const intervalMs = duration('LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS', 600_000)
  const maxBackoffMs = duration('LUCKY_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS', Math.max(intervalMs, 3_600_000))
  const jitter = Number(env.LUCKY_DESKTOP_UPDATE_CHECK_JITTER ?? 0.2)
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1 || maxBackoffMs < intervalMs) {
    throw new Error('desktop update: check jitter must be in [0, 1] and max backoff must cover the check interval')
  }
  return { intervalMs, maxBackoffMs, jitter }
}

/** One completion-based deadline shared by periodic and explicit checks. */
export class UpdateSchedule {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending: Promise<DesktopUpdateState> | undefined
  private activeChecks = 0
  private disposed = false
  private nextCheck = -Infinity
  private delay: number

  /**
   * @param updates - Coordinator that joins network checks and retains prepared packages.
   * @param config - Validated polling options.
   * @param random - Instance-local uniform sample in [0, 1).
   * @param now - Monotonic milliseconds, independent of wall-clock corrections.
   */
  constructor(
    private readonly updates: Pick<DesktopUpdateCoordinator, 'check' | 'state'>,
    private readonly config: UpdateScheduleConfig,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.delay = config.intervalMs
  }

  /**
   * Start immediately when due; an explicit request bypasses the deadline and shares in-flight work.
   * @param force - Whether explicit intent bypasses the automatic deadline.
   * @returns Current state when not due, otherwise the coordinator result. Disposal rejects new work.
   */
  async check(force = false): Promise<DesktopUpdateState> {
    if (this.disposed) throw new Error('desktop update: polling is disposed')
    if (this.pending !== undefined && !force) return this.pending
    if (!force && this.now() < this.nextCheck) return this.updates.state
    clearTimeout(this.timer)
    this.timer = undefined
    this.activeChecks++
    this.pending = Promise.resolve().then(() => {
      if (this.disposed) throw new Error('desktop update: polling is disposed')
      return this.updates.check()
    }).then(
      (state) => {
        this.complete(state.phase === 'error' && state.failedOperation === 'check')
        return state
      },
      (error: unknown) => { this.complete(true); throw error },
    )
    return this.pending
  }

  /** Stop timers and prevent late completion from rearming; the coordinator owns pending network teardown. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private complete(failed: boolean): void {
    // A joined caller publishes through the coordinator but advances the retry delay only once.
    if (--this.activeChecks !== 0) return
    this.pending = undefined
    this.schedule(failed)
  }

  private schedule(failed: boolean): void {
    if (this.disposed) return
    const { intervalMs, maxBackoffMs, jitter } = this.config
    this.delay = failed ? Math.min(maxBackoffMs, this.delay * 2) : intervalMs
    const lower = Math.max(1_000, this.delay * (1 - jitter))
    const upper = Math.min(maxBackoffMs, this.delay * (1 + jitter))
    const delay = Math.round(lower + (upper - lower) * this.random())
    this.nextCheck = this.now() + delay
    this.timer = setTimeout(() => {
      void this.check(true).catch((error: unknown) => { log.error({ err: error }, 'update check failed') })
    }, delay)
  }
}
