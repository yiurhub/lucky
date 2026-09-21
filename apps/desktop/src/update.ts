/** Auto-update for the packaged app (dsh desktop's `update-coordinator` plus
 *  `update-schedule`, driven without a dialog).
 *
 *  dsh's desktop asks the user before downloading and again before installing,
 *  which is why its coordinator separates the two operations and its shell owns
 *  a dialog window. Lucky has no update window: the drive below checks on
 *  launch, downloads what it finds, and lets the prepared package install when
 *  the user next quits — the one restart they were going to make anyway.
 *
 *  Every state the coordinator publishes goes to every open window over
 *  `UPDATE_STATE_CHANNEL`, so a future settings row can render progress without
 *  this module knowing about it. */

import { app, BrowserWindow } from 'electron'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'
import { stopBundledBackend } from './backend.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { UpdateSchedule, resolveUpdateScheduleConfig } from './update-schedule.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

function publish(state: DesktopUpdateState): DesktopUpdateState {
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}`)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(UPDATE_STATE_CHANNEL, state)
  }
  return state
}

/**
 * Start the packaged app's update loop.
 * @returns A disposer that stops polling and detaches the updater's listeners.
 */
export function startAutoUpdate(baseUrl: string): () => void {
  const coordinator = new DesktopUpdateCoordinator(
    publish,
    // Installation replaces the app; the backend this shell spawned must be gone
    // first or its port and its database handle outlive the process that owns them.
    // The stop is awaited: it asks the backend to put itself away (its embedded
    // dsh host holds a port), and an install that raced that would leave it.
    () => stopBundledBackend(baseUrl).then(() => true),
    undefined,
    undefined,
    undefined,
    true,
  )
  const schedule = new UpdateSchedule(coordinator, resolveUpdateScheduleConfig(process.env))

  void (async () => {
    const state = await schedule.check(true)
    if (state.phase !== 'available' || state.version === undefined) return
    await coordinator.download(state.version)
  })().catch((error: unknown) => {
    log.warn(`startup check failed: ${error instanceof Error ? error.message : String(error)}`)
  })

  return () => {
    schedule.dispose()
    coordinator.dispose()
  }
}

/** Whether this process can be updated at all — a packaged app with a feed. */
export function autoUpdateAvailable(): boolean {
  return app.isPackaged
}
