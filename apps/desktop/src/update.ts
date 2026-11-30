/** Desktop auto-update (dsh desktop's coordinator + schedule).
 *
 *  Automatic checks only discover a version; downloading and installing are
 *  the user's explicit actions, exactly as dsh splits them. The shell asks at
 *  launch, on window focus and on system resume, and exposes the same four
 *  operations to the console's settings row. Installation is an explicit
 *  coordinator action: it locks request admission, stops the backend the shell
 *  spawned, then relaunches into the new version. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, powerMonitor } from 'electron'
import type { DesktopUpdateChannel, DesktopUpdateState } from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { backendHost, stopBundledBackend } from './backend.js'
import { packagedUpdateChannel } from './update-channel.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { DesktopUpdatePreparationError } from './update-error.js'
import { UpdateSchedule, resolveUpdateScheduleConfig } from './update-schedule.js'
import { loadUpdateChannel, saveUpdateChannel } from './update-settings.js'
import { setInstallerOwnsQuit } from './quit-state.js'
import { scope } from './log.js'

const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

let coordinator: DesktopUpdateCoordinator | undefined
let schedule: UpdateSchedule | undefined
let channel: DesktopUpdateChannel = 'nightly'

function publish(state: DesktopUpdateState): DesktopUpdateState {
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}`)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(UPDATE_STATE_CHANNEL, state)
  }
  return state
}

/** Lock request admission and stop the backend the shell spawned, refusing
 *  installation when either fails. An adopted or external backend is not ours
 *  to lock or stop. */
async function beforeUpdateRestart(): Promise<boolean> {
  const host = backendHost()
  if (host === undefined) return true
  try {
    const inspection = await host.inspectQuit()
    if (inspection.activeTasks) {
      throw new DesktopUpdatePreparationError('tasks-unavailable', '还有任务在运行，完成后再安装更新')
    }
    await host.updateTasks('lock')
  } catch (e) {
    if (e instanceof DesktopUpdatePreparationError) throw e
    throw new DesktopUpdatePreparationError('tasks-unavailable', '更新前无法锁定后端请求', errorMessage(e))
  }
  try {
    await stopBundledBackend(true)
  } catch (e) {
    throw new DesktopUpdatePreparationError('stop-failed', '后端未能优雅退出，本次不安装更新', errorMessage(e))
  }
  // QuitAndInstall owns the quit from here; the shell must not re-run its
  // Host-task confirmation or teardown (dsh's shellInstallerOwnsQuit).
  setInstallerOwnsQuit(true)
  return true
}

/**
 * Arm the packaged app's update loop. Automatic checks discover a version but
 * never download; a check runs at launch, on focus and on resume.
 * @returns A disposer that detaches every listener and timer.
 */
export function startAutoUpdate(): () => void {
  channel = loadUpdateChannel(packagedUpdateChannel())
  const updates = new DesktopUpdateCoordinator(publish, beforeUpdateRestart, undefined, undefined, undefined, channel)
  coordinator = updates
  const polling = new UpdateSchedule(updates, resolveUpdateScheduleConfig(process.env))
  schedule = polling

  const check = (): void => {
    void polling.check(false).catch((error: unknown) => {
      log.warn(`automatic update check failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const onResume = (): void => { check() }
  app.on('browser-window-focus', onResume)
  powerMonitor.on('resume', onResume)
  check()

  return () => {
    app.off('browser-window-focus', onResume)
    powerMonitor.off('resume', onResume)
    polling.dispose()
    updates.dispose()
    coordinator = undefined
    schedule = undefined
  }
}

/** Whether this process has a packaged update source. */
export function autoUpdateAvailable(): boolean {
  return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
}

/** The latest observable update state. */
export function getUpdateState(): DesktopUpdateState {
  return coordinator?.state ?? { phase: 'idle', channel, available: autoUpdateAvailable() }
}

/** Run an explicit check, bypassing the automatic deadline. */
export async function checkForUpdates(): Promise<DesktopUpdateState> {
  if (schedule === undefined) throw new Error('desktop update: no update source is armed')
  return await schedule.check(true)
}

/** Download the checked version the user confirmed. */
export async function downloadUpdate(version: string): Promise<DesktopUpdateState> {
  if (coordinator === undefined) throw new Error('desktop update: no update source is armed')
  return await coordinator.download(version)
}

/** Install the prepared version and relaunch. */
export async function installUpdate(version: string): Promise<DesktopUpdateState> {
  if (coordinator === undefined) throw new Error('desktop update: no update source is armed')
  try {
    const state = await coordinator.install(version)
    if (state.phase !== 'installing') setInstallerOwnsQuit(false)
    return state
  } catch (error) {
    setInstallerOwnsQuit(false)
    throw error
  }
}

/** The channel currently followed. */
export function getUpdateChannel(): DesktopUpdateChannel {
  return channel
}

/**
 * Save and follow another channel, then check its feed.
 * @param next - Validated operator channel.
 * @returns The new feed's check result.
 */
export async function setUpdateChannel(next: DesktopUpdateChannel): Promise<DesktopUpdateState> {
  if (next === channel) return getUpdateState()
  if (coordinator === undefined) {
    channel = next
    saveUpdateChannel(next)
    return { phase: 'idle', channel, available: autoUpdateAvailable() }
  }
  coordinator.setChannel(next)
  channel = next
  saveUpdateChannel(next)
  return await checkForUpdates()
}
