import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'
import {
  DesktopUpdateSchedule,
  resolveDesktopUpdateScheduleConfig,
} from 'lucky-live2d/update-schedule.js'

describe('resolveDesktopUpdateScheduleConfig', () => {
  it('uses the default interval, backoff cap and jitter', () => {
    expect(resolveDesktopUpdateScheduleConfig({})).toEqual({
      intervalMs: 600_000,
      maxBackoffMs: 3_600_000,
      jitter: 0.2,
    })
  })

  it('reads overrides and stretches the default backoff cap to the interval', () => {
    expect(resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '10000',
      LUCKY_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS: '40000',
      LUCKY_DESKTOP_UPDATE_CHECK_JITTER: '0.5',
    })).toEqual({ intervalMs: 10_000, maxBackoffMs: 40_000, jitter: 0.5 })
    expect(resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '4000000',
    })).toEqual({ intervalMs: 4_000_000, maxBackoffMs: 4_000_000, jitter: 0.2 })
  })

  it('rejects invalid durations, jitter and inverted windows', () => {
    expect(() => resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '500',
    })).toThrow(/LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS/)
    expect(() => resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '10000',
      LUCKY_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS: '5000',
    })).toThrow(/max backoff/)
    expect(() => resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_JITTER: '1.5',
    })).toThrow(/check jitter/)
    expect(() => resolveDesktopUpdateScheduleConfig({
      LUCKY_DESKTOP_UPDATE_CHECK_JITTER: 'abc',
    })).toThrow(/check jitter/)
  })
})

describe('DesktopUpdateSchedule', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('coalesces early checks, backs off after failures and stops after dispose', async () => {
    let clock = 0
    let result: DesktopUpdateState = { phase: 'idle' }
    const check = vi.fn(async (_manual?: boolean): Promise<DesktopUpdateState> => result)
    const updates = {
      get state(): DesktopUpdateState { return result },
      check,
    }
    const schedule = new DesktopUpdateSchedule(
      updates,
      { intervalMs: 10_000, maxBackoffMs: 40_000, jitter: 0 },
      () => 0.5,
      () => clock,
    )

    expect(await schedule.check()).toEqual({ phase: 'idle' })
    expect(check).toHaveBeenCalledExactlyOnceWith(false)
    expect(await schedule.check()).toEqual({ phase: 'idle' })
    expect(check).toHaveBeenCalledOnce()

    result = { phase: 'error', failedOperation: 'check' }
    clock = 10_000
    await vi.advanceTimersByTimeAsync(10_000)
    await Promise.resolve()
    expect(check).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenLastCalledWith(false)

    clock = 20_000
    expect(await schedule.check()).toEqual(result)
    expect(check).toHaveBeenCalledTimes(2)

    schedule.dispose()
    clock = 30_000
    await vi.advanceTimersByTimeAsync(20_000)
    expect(check).toHaveBeenCalledTimes(2)
    await expect(schedule.check(true)).rejects.toThrow('disposed')
  })

  it('joins an in-flight automatic check and lets an explicit check bypass the deadline', async () => {
    let clock = 0
    let resolveCheck: (state: DesktopUpdateState) => void = () => {}
    const check = vi.fn((_manual?: boolean) => new Promise<DesktopUpdateState>((resolve) => { resolveCheck = resolve }))
    const updates = {
      get state(): DesktopUpdateState { return { phase: 'idle' } },
      check,
    }
    const schedule = new DesktopUpdateSchedule(
      updates,
      { intervalMs: 10_000, maxBackoffMs: 40_000, jitter: 0 },
      () => 0.5,
      () => clock,
    )

    const first = schedule.check(false)
    const joined = schedule.check(false)
    await Promise.resolve()
    expect(check).toHaveBeenCalledTimes(1)
    resolveCheck({ phase: 'idle' })
    await Promise.all([first, joined])
    expect(check).toHaveBeenCalledTimes(1)

    clock = 5_000
    expect(await schedule.check(false)).toEqual({ phase: 'idle' })
    expect(check).toHaveBeenCalledTimes(1)

    const explicit = schedule.check(true)
    await Promise.resolve()
    expect(check).toHaveBeenCalledTimes(2)
    expect(check).toHaveBeenLastCalledWith(true)
    resolveCheck({ phase: 'idle' })
    await explicit
    schedule.dispose()
  })
})
