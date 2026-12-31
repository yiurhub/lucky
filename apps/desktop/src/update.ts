/** Desktop auto-update (dsh desktop's coordinator + schedule). One release
 *  carries both the application and its matching agent packages: the feed
 *  check, download and install cover lucky and the bundled dsh agent
 *  together, with no separately installed agent layer. */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, powerMonitor } from 'electron'
import type {
  DesktopUpdateChannel,
  DesktopUpdateState,
} from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { backendHost, stopBundledBackend } from './backend.js'
import { packagedUpdateChannel, packagedUpdateSource } from './update-channel.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { DesktopUpdatePreparationError } from './update-error.js'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.js'
import { DesktopUpdateSettings, type DesktopUpdateConfigVersion } from './update-settings.js'
import { setInstallerOwnsQuit } from './quit-state.js'
import { t } from './locale.js'
import { scope } from './log.js'

const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

let updates: DesktopUpdateCoordinator | undefined
let updateSchedule: DesktopUpdateSchedule | undefined
let channelSettings: DesktopUpdateSettings | undefined
let channel: DesktopUpdateChannel = 'nightly'
let configVersion: DesktopUpdateConfigVersion = '0'
let unlocked = false

/** The dsh agent version bundled with this release, sent on feed metadata
 *  checks as dsh desktop sends its bundled dsh version. */
function readBundledDshVersion(): string {
  try {
    const manifest = join(process.resourcesPath, 'backend', 'node_modules', '@deepseek-ai', 'dsh-base', 'package.json')
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }
    if (typeof parsed.version === 'string') return parsed.version
  } catch {
    // Development or a tree without the staged backend: the app version is the closest identity.
  }
  return app.getVersion()
}

function updateState(): DesktopUpdateState {
  return {
    ...(updates?.state ?? { phase: 'idle' as const }),
    channel,
    available: autoUpdateAvailable(),
  }
}

function broadcast(): void {
  const state = updateState()
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}`)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(UPDATE_STATE_CHANNEL, state)
  }
}

function publishUpdate(state: DesktopUpdateState): DesktopUpdateState {
  // The coordinator owns its state; publishing reads it back with channel facts.
  void state
  broadcast()
  return updateState()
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
      throw new DesktopUpdatePreparationError('tasks-unavailable', t('update.tasksUnavailable'))
    }
    await host.updateTasks('lock')
  } catch (error) {
    if (error instanceof DesktopUpdatePreparationError) throw error
    throw new DesktopUpdatePreparationError('tasks-unavailable', t('update.tasksLockFailed'), errorMessage(error))
  }
  try {
    await stopBundledBackend(true)
  } catch (error) {
    throw new DesktopUpdatePreparationError('stop-failed', t('update.stopFailed'), errorMessage(error))
  }
  // QuitAndInstall owns the quit from here; the shell must not re-run its
  // Host-task confirmation or teardown (dsh's shellInstallerOwnsQuit).
  setInstallerOwnsQuit(true)
  return true
}

/**
 * Arm the packaged app's update loop. Automatic checks discover versions but
 * never download; they follow dsh's completion-based schedule, so a check runs
 * at launch, on focus/resume once due, and on a backoff timer.
 * @returns A disposer that detaches every listener and timer.
 */
export function startAutoUpdate(): Promise<() => void> {
  const packagedChannel = packagedUpdateChannel()
  const packagedSource = packagedUpdateSource()
  channelSettings = new DesktopUpdateSettings(app.getPath('userData'), packagedChannel)
  const initial = channelSettings.load()
  if (initial.kind === 'error') {
    channel = packagedChannel
    configVersion = '0'
    unlocked = false
  } else {
    channel = initial.channel
    configVersion = initial.configVersion
    unlocked = initial.unlocked
  }
  let polling: DesktopUpdateSchedule | undefined
  if (autoUpdateAvailable()) {
    const coordinator = new DesktopUpdateCoordinator(
      publishUpdate,
      beforeUpdateRestart,
      undefined,
      undefined,
      undefined,
      undefined,
      channel,
      undefined,
      () => ({ configVersion, unlocked, bundledDshVersion: readBundledDshVersion() }),
      packagedSource,
    )
    if (initial.kind === 'error') coordinator.suspendConfiguration(initial.error.message, 'startup')
    updates = coordinator
    polling = new DesktopUpdateSchedule(coordinator, resolveDesktopUpdateScheduleConfig(process.env))
    updateSchedule = polling
  } else {
    updates = undefined
    updateSchedule = undefined
  }
  const check = (): void => {
    if (polling === undefined) return
    void polling.check(false).catch((error: unknown) => {
      log.warn(`automatic update check failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const onResume = (): void => { check() }
  app.on('browser-window-focus', onResume)
  powerMonitor.on('resume', onResume)
  check()

  return Promise.resolve(() => {
    app.off('browser-window-focus', onResume)
    powerMonitor.off('resume', onResume)
    polling?.dispose()
    updates?.dispose()
    updates = undefined
    updateSchedule = undefined
    channelSettings = undefined
  })
}

/** Whether this process has a packaged update source. */
export function autoUpdateAvailable(): boolean {
  return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
}

/** The latest observable update state. */
export function getUpdateState(): DesktopUpdateState {
  return updateState()
}

/** Run an explicit check, bypassing the automatic deadline. */
export async function checkForUpdates(): Promise<DesktopUpdateState> {
  if (updateSchedule !== undefined) await updateSchedule.check(true)
  return updateState()
}

// Each confirmation names the exact version the user saw; the coordinator owns
// the rest of dsh's guarded lifecycle (revision checks, one transfer at a time).

/** Download the checked release. */
export async function downloadUpdate(version: string): Promise<DesktopUpdateState> {
  const state = updates?.state
  const downloadable = updates !== undefined && state !== undefined && state.version === version
    && (state.phase === 'available' || (state.phase === 'error' && state.failedOperation === 'download'))
  if (!downloadable || updates === undefined) {
    const transferring = state !== undefined
      && (state.phase === 'downloading' || state.phase === 'verifying' || state.phase === 'ready')
    if (transferring) return updateState()
    throw new Error('desktop update: download confirmation is stale')
  }
  await updates.download(version)
  return updateState()
}

/** Install the prepared release and relaunch. */
export async function installUpdate(version: string): Promise<DesktopUpdateState> {
  const state = updates?.state
  const installable = updates !== undefined && state !== undefined && state.version === version
    && (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install'))
  if (!installable || updates === undefined) throw new Error('desktop update: confirmed target is not ready')
  try {
    const installed = await updates.install(version)
    if (installed.phase !== 'installing') setInstallerOwnsQuit(false)
    return updateState()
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
 * @returns The new check result.
 */
export async function setUpdateChannel(next: DesktopUpdateChannel): Promise<DesktopUpdateState> {
  const requested: string = next
  if (requested !== 'nightly' && requested !== 'stable') throw new Error('desktop update: invalid channel')
  if (updates === undefined || channelSettings === undefined) {
    if (channelSettings !== undefined) channelSettings.save(next)
    channel = next
    configVersion = '1'
    unlocked = true
    broadcast()
    return updateState()
  }
  const store = channelSettings
  const outcome = await updates.switchChannel(next, () => {
    store.save(next)
    channel = next
    configVersion = '1'
    unlocked = true
    return Promise.resolve()
  })
  if (outcome === 'applied') log.info(`channel switched to ${next}`)
  return updateState()
}
