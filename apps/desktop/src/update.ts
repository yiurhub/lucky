/** Desktop auto-update (dsh desktop's coordinator + schedule) plus the
 *  agent-generic update layer: the desktop release feed and the configured
 *  agent implementation's own provider are checked together and installed as
 *  one user action. */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, powerMonitor } from 'electron'
import {
  AGENT_UPDATE_PROGRESS_EVENT,
  type DesktopUpdateChannel,
  type DesktopUpdateState,
} from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { apiRpc } from './api-fetch.js'
import { backendHost, stopBundledBackend } from './backend.js'
import { packagedUpdateChannel, packagedUpdateSource } from './update-channel.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { DesktopUpdatePreparationError } from './update-error.js'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.js'
import { DesktopUpdateSettings, type DesktopUpdateConfigVersion } from './update-settings.js'
import {
  AgentUpdateController,
  mergeDesktopUpdateState,
  type AgentUpdateApplyReply,
  type AgentUpdateCheckReply,
  type AgentUpdatePrepareReply,
  type AgentUpdateTransport,
} from './updates/agent-update.js'
import { setInstallerOwnsQuit } from './quit-state.js'
import { t } from './locale.js'
import { scope } from './log.js'

const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

interface StartOptions {
  /** The local backend origin the agent update routes live on. */
  readonly baseUrl: string
  /** False for remote/adopted backends: the agent layer is not this shell's to update. */
  readonly localBackend: boolean
}

let coordinator: DesktopUpdateCoordinator | undefined
let schedule: DesktopUpdateSchedule | undefined
let agentUpdates: AgentUpdateController | undefined
let settings: DesktopUpdateSettings | undefined
let channel: DesktopUpdateChannel = 'nightly'
let configVersion: DesktopUpdateConfigVersion = '0'
let unlocked = false
let agentBaseUrl: string | undefined
let agentLocal = false

/** The bundled lucky version, sent on feed metadata checks. */
function bundledLuckyVersion(): string {
  try {
    const manifest = join(process.resourcesPath, 'backend', 'node_modules', '@deepseek-ai', 'dsh-base', 'package.json')
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }
    if (typeof parsed.version === 'string') return parsed.version
  } catch {
    // Development or a tree without the staged backend: the app version is the closest identity.
  }
  return app.getVersion()
}

/** Combine the desktop release state with the agent layer's state: when lucky
 *  itself is idle, an agent-only update drives the visible phase and version. */
function snapshot(): DesktopUpdateState {
  const lucky = coordinator?.state ?? { phase: 'idle' as const }
  const agent = agentUpdates?.state ?? { phase: 'idle' as const }
  return mergeDesktopUpdateState(lucky, agent, { channel, available: autoUpdateAvailable() })
}

function broadcast(): void {
  const state = snapshot()
  const agentPhase = state.agent?.phase
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}${agentPhase === undefined || agentPhase === 'idle' ? '' : ` · agent ${agentPhase}`}`)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(UPDATE_STATE_CHANNEL, state)
  }
}

function publish(state: DesktopUpdateState): DesktopUpdateState {
  // The coordinator owns its state; the published snapshot adds the agent layer.
  void state
  broadcast()
  return snapshot()
}

async function agentRequest<T>(method: string, input: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const base = agentBaseUrl
  if (base === undefined) throw new Error('desktop update: backend base URL is unavailable')
  return apiRpc<T>(base, `agentUpdate.${method}`, input, AbortSignal.timeout(timeoutMs))
}

/** Subscribe to the backend's prepare-progress bus event over its existing
 *  `/ws` push channel (the same frame the renderer's event socket reads). */
function watchAgentProgress(version: string, onPercent: (percent: number) => void): () => void {
  const base = agentBaseUrl
  if (base === undefined || typeof WebSocket !== 'function') return () => undefined
  let socket: WebSocket
  try {
    socket = new WebSocket(`${base.replace(/^http/u, 'ws')}/ws`)
  } catch {
    return () => undefined
  }
  let closed = false
  const wireType = AGENT_UPDATE_PROGRESS_EVENT.replace(':', '.')
  socket.onmessage = (event: MessageEvent): void => {
    if (closed) return
    try {
      const frame = JSON.parse(String(event.data)) as {
        method?: unknown
        payload?: { type?: unknown; version?: unknown; percent?: unknown }
      }
      if (frame.method !== 'event' || frame.payload?.type !== wireType) return
      if (frame.payload.version !== version || typeof frame.payload.percent !== 'number') return
      onPercent(frame.payload.percent)
    } catch {
      /* malformed frame — ignore */
    }
  }
  socket.onerror = (): void => undefined
  return () => {
    closed = true
    try {
      socket.close()
    } catch {
      /* already closed */
    }
  }
}

const transport: AgentUpdateTransport = {
  check: channelName => agentRequest<AgentUpdateCheckReply>('check', { channel: channelName }, 40_000),
  prepare: version => agentRequest<AgentUpdatePrepareReply>('prepare', { version }, 600_000),
  apply: version => agentRequest<AgentUpdateApplyReply>('apply', { version }, 60_000),
  watchProgress: watchAgentProgress,
}

async function checkAgent(manual: boolean): Promise<void> {
  if (!agentLocal || agentBaseUrl === undefined || agentUpdates === undefined) return
  if (!manual && backendHost() === undefined) return
  await agentUpdates.check(manual, channel)
}

/** Re-run the agent layer check once the local backend is reachable. */
export async function refreshAgentUpdate(): Promise<void> {
  await checkAgent(false)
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
  } catch (e) {
    if (e instanceof DesktopUpdatePreparationError) throw e
    throw new DesktopUpdatePreparationError('tasks-unavailable', t('update.tasksLockFailed'), errorMessage(e))
  }
  try {
    await stopBundledBackend(true)
  } catch (e) {
    throw new DesktopUpdatePreparationError('stop-failed', t('update.stopFailed'), errorMessage(e))
  }
  // QuitAndInstall owns the quit from here; the shell must not re-run its
  // Host-task confirmation or teardown (dsh's shellInstallerOwnsQuit).
  setInstallerOwnsQuit(true)
  return true
}

/**
 * Arm the packaged app's update loop. Automatic checks discover versions but
 * never download; both layers share dsh's completion-based schedule, so a
 * check runs at launch, on focus/resume once due, and on a backoff timer.
 * @returns A disposer that detaches every listener and timer.
 */
export function startAutoUpdate(options: StartOptions): Promise<() => void> {
  agentBaseUrl = options.baseUrl
  agentLocal = options.localBackend
  const packagedChannel = packagedUpdateChannel()
  const packagedSource = packagedUpdateSource()
  settings = new DesktopUpdateSettings(app.getPath('userData'), packagedChannel)
  const initial = settings.load()
  if (initial.kind === 'error') {
    channel = packagedChannel
    configVersion = '0'
    unlocked = false
  } else {
    channel = initial.channel
    configVersion = initial.configVersion
    unlocked = initial.unlocked
  }
  const hasFeed = autoUpdateAvailable()
  let updates: DesktopUpdateCoordinator | undefined
  let polling: DesktopUpdateSchedule | undefined
  let agentPolling: DesktopUpdateSchedule | undefined
  if (hasFeed) {
    updates = new DesktopUpdateCoordinator(
      publish,
      beforeUpdateRestart,
      undefined,
      undefined,
      undefined,
      undefined,
      channel,
      undefined,
      () => ({ configVersion, unlocked, bundledLuckyVersion: bundledLuckyVersion() }),
      packagedSource,
    )
    if (initial.kind === 'error') updates.suspendConfiguration(initial.error.message, 'startup')
    coordinator = updates
    polling = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))
    schedule = polling
  } else {
    coordinator = undefined
    schedule = undefined
  }
  const controller = new AgentUpdateController(transport, () => { broadcast() })
  agentUpdates = controller
  if (agentLocal) {
    agentPolling = new DesktopUpdateSchedule(
      {
        get state() { return snapshot() },
        check: async (manual?: boolean) => {
          await checkAgent(manual === true)
          return snapshot()
        },
      },
      resolveDesktopUpdateScheduleConfig(process.env),
    )
  }
  const check = (): void => {
    if (polling !== undefined) {
      void polling.check(false).catch((error: unknown) => {
        log.warn(`automatic update check failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    if (agentPolling !== undefined) {
      void agentPolling.check(false).catch((error: unknown) => {
        log.warn(`automatic agent update check failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
  }
  const onResume = (): void => { check() }
  app.on('browser-window-focus', onResume)
  powerMonitor.on('resume', onResume)
  check()

  return Promise.resolve(() => {
    app.off('browser-window-focus', onResume)
    powerMonitor.off('resume', onResume)
    polling?.dispose()
    agentPolling?.dispose()
    updates?.dispose()
    coordinator = undefined
    schedule = undefined
    settings = undefined
    agentUpdates?.reset()
    agentUpdates = undefined
    agentBaseUrl = undefined
    agentLocal = false
  })
}

/** Whether this process has a packaged update source. */
export function autoUpdateAvailable(): boolean {
  return app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
}

/** The latest observable update state (desktop release + agent layer). */
export function getUpdateState(): DesktopUpdateState {
  return snapshot()
}

/** Run an explicit check, bypassing the automatic deadline. */
export async function checkForUpdates(): Promise<DesktopUpdateState> {
  const lucky = schedule === undefined ? Promise.resolve() : schedule.check(true)
  const [luckyResult] = await Promise.allSettled([lucky, checkAgent(true)])
  if (luckyResult.status === 'rejected') throw luckyResult.reason
  return snapshot()
}

function luckyDownloadTarget(state: DesktopUpdateState, version: string): boolean {
  if (state.version !== version) return false
  return state.phase === 'available' || (state.phase === 'error' && state.failedOperation === 'download')
}

function luckyInstallTarget(state: DesktopUpdateState, version: string): boolean {
  if (state.version !== version) return false
  return state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')
}

/** Download the checked desktop release and, when offered, stage the agent layer. */
export async function downloadUpdate(version: string): Promise<DesktopUpdateState> {
  const controller = agentUpdates
  const luck = coordinator
  const luckyTarget = luck !== undefined && luckyDownloadTarget(luck.state, version)
  const agentState = controller?.state
  const agentVersion = agentState?.availableVersion
  const agentOffered = controller !== undefined && agentVersion !== undefined && agentState !== undefined && (
    agentState.phase === 'available'
    || (agentState.phase === 'error' && agentState.failedOperation === 'download')
  )
  const agentTarget = agentOffered && (luckyTarget || agentVersion === version)
  if (!luckyTarget && !agentTarget) {
    const running = agentState?.phase === 'downloading' || agentState?.phase === 'ready'
      || (luck !== undefined && (luck.state.phase === 'downloading' || luck.state.phase === 'verifying' || luck.state.phase === 'ready'))
    if (running) return snapshot()
    throw new Error('desktop update: download confirmation is stale')
  }
  const runs: Promise<unknown>[] = []
  if (luckyTarget) runs.push(luck.download(version))
  if (agentTarget) runs.push(controller.prepare(agentVersion))
  const results = await Promise.allSettled(runs)
  const rejected = results.find(result => result.status === 'rejected')
  if (rejected?.status === 'rejected') throw rejected.reason
  return snapshot()
}

async function restartForAgentUpdate(): Promise<void> {
  try {
    await stopBundledBackend(true)
  } catch (error) {
    log.warn(`backend stop before agent restart failed: ${errorMessage(error)}`)
  }
  app.relaunch()
  app.exit(0)
}

/** Apply the staged agent layer, install the prepared desktop release, and relaunch. */
export async function installUpdate(version: string): Promise<DesktopUpdateState> {
  const controller = agentUpdates
  const luck = coordinator
  const luckyReady = luck !== undefined && luckyInstallTarget(luck.state, version)
  const agentState = controller?.state
  const agentVersion = agentState?.availableVersion
  const agentInstallable = controller !== undefined && agentState !== undefined && agentVersion !== undefined && (
    agentState.phase === 'ready' || (agentState.phase === 'error' && agentState.failedOperation === 'install')
  )
  const agentTarget = agentInstallable && (luckyReady || agentVersion === version)
  if (!luckyReady && !agentTarget) throw new Error('desktop update: confirmed target is not ready')
  let agentApplied = false
  if (agentTarget) {
    const outcome = await controller.apply(agentVersion)
    if (!outcome.applied) {
      if (!luckyReady) return snapshot()
      throw new Error(outcome.message ?? 'agent update could not be applied')
    }
    agentApplied = true
  }
  if (luckyReady) {
    try {
      const state = await luck.install(version)
      if (state.phase !== 'installing') {
        setInstallerOwnsQuit(false)
        if (agentApplied) controller?.restoreReady()
      }
      return snapshot()
    } catch (error) {
      setInstallerOwnsQuit(false)
      if (agentApplied) controller?.restoreReady()
      throw error
    }
  }
  if (agentApplied) {
    await restartForAgentUpdate()
    return snapshot()
  }
  throw new Error('desktop update: confirmed target is not ready')
}

/** The channel currently followed. */
export function getUpdateChannel(): DesktopUpdateChannel {
  return channel
}

/**
 * Save and follow another channel, then check its feed and the agent layer.
 * @param next - Validated operator channel.
 * @returns The new check result.
 */
export async function setUpdateChannel(next: DesktopUpdateChannel): Promise<DesktopUpdateState> {
  const requested: string = next
  if (requested !== 'nightly' && requested !== 'stable') throw new Error('desktop update: invalid channel')
  if (agentUpdates?.transferActive === true) throw new Error('desktop update: an update is in progress')
  if (coordinator === undefined || settings === undefined) {
    if (settings !== undefined) settings.save(next)
    channel = next
    configVersion = '1'
    unlocked = true
    agentUpdates?.reset()
    await checkAgent(true)
    broadcast()
    return snapshot()
  }
  const store = settings
  const outcome = await coordinator.switchChannel(next, () => {
    store.save(next)
    channel = next
    configVersion = '1'
    unlocked = true
    return Promise.resolve()
  })
  if (outcome === 'applied') log.info(`channel switched to ${next}`)
  agentUpdates?.reset()
  await checkAgent(true)
  return snapshot()
}
