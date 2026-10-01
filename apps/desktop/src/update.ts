/** Auto-update for the packaged app (dsh desktop's `update-coordinator` plus
 *  `update-schedule`, driven without a dialog).
 *
 *  dsh's desktop asks the user before downloading and again before installing,
 *  which is why its coordinator separates the two operations and its shell owns
 *  a dialog window. Lucky has no update window: the loop below checks on
 *  launch and downloads what it finds; installation rides the next quit —
 *  main hands the staged version to the coordinator's own install, whose
 *  beforeRestart locks request admission and stops the backend the shell owns
 *  before `quitAndInstall` may replace it. A backend that will not stop
 *  gracefully refuses the installation instead of racing it.
 *
 *  Every state the coordinator publishes goes to every open window over
 *  `UPDATE_STATE_CHANNEL`, so a future settings row can render progress without
 *  this module knowing about it. */

import { app, BrowserWindow } from 'electron'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { backendHost, stopBundledBackend } from './backend.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { DesktopUpdatePreparationError } from './update-error.js'
import { UpdateSchedule, resolveUpdateScheduleConfig } from './update-schedule.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

/** Unset by the disposer, so a quit after it sees no staged install. */
let coordinator: DesktopUpdateCoordinator | undefined

function publish(state: DesktopUpdateState): DesktopUpdateState {
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}`)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(UPDATE_STATE_CHANNEL, state)
  }
  return state
}

/** The coordinator's beforeRestart: lock request admission, then stop the
 *  backend the shell spawned, refusing installation when either fails — dsh's
 *  preparation vocabulary, where "stopped weakly" means "do not replace the
 *  app yet". An adopted or external backend is not ours to lock or stop. */
async function beforeUpdateRestart(): Promise<boolean> {
  const host = backendHost()
  if (host === undefined) return true
  try {
    await host.updateTasks('lock')
  } catch (e) {
    throw new DesktopUpdatePreparationError('tasks-unavailable', '更新前无法锁定后端请求', errorMessage(e))
  }
  try {
    await stopBundledBackend(true)
  } catch (e) {
    throw new DesktopUpdatePreparationError('stop-failed', '后端未能优雅退出，本次不安装更新', errorMessage(e))
  }
  return true
}

/**
 * Start the packaged app's update loop: one launch check, download what it
 * finds, and leave installation to the quit handoff.
 * @returns A disposer that stops polling and detaches the updater's listeners.
 */
export function startAutoUpdate(): () => void {
  const updates = new DesktopUpdateCoordinator(publish, beforeUpdateRestart)
  coordinator = updates
  const schedule = new UpdateSchedule(updates, resolveUpdateScheduleConfig(process.env))

  void (async () => {
    const state = await schedule.check(true)
    if (state.phase !== 'available' || state.version === undefined) return
    await updates.download(state.version)
  })().catch((error: unknown) => {
    log.warn(`startup check failed: ${error instanceof Error ? error.message : String(error)}`)
  })

  return () => {
    schedule.dispose()
    updates.dispose()
    coordinator = undefined
  }
}

/** Whether this process can be updated at all — a packaged app with a feed. */
export function autoUpdateAvailable(): boolean {
  return app.isPackaged
}

/** The downloaded version staged for installation, when one is ready. */
export function preparedUpdateVersion(): string | undefined {
  const state = coordinator?.state
  return state?.phase === 'ready' ? state.version : undefined
}

/**
 * Install the staged version — the coordinator's own handoff, whose
 * `beforeRestart` locks admission and stops the backend gracefully before
 * `quitAndInstall` replaces the app (silent, and the app stays closed after
 * the user-initiated quit it rode). A refusal returns a non-installing state;
 * the caller then quits without installing.
 */
export async function installPreparedUpdate(version: string): Promise<DesktopUpdateState> {
  if (coordinator === undefined) throw new Error('desktop update: no coordinator is armed')
  return coordinator.install(version)
}
