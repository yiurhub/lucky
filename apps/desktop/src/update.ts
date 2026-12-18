/** Desktop auto-update (dsh desktop's coordinator + schedule) plus the
 *  agent-generic update layer: the desktop release feed and the configured
 *  agent implementation's own provider are checked together and installed as
 *  one user action. */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, powerMonitor } from 'electron'
import type {
  DesktopAgentUpdateState,
  DesktopUpdateChannel,
  DesktopUpdateState,
} from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { apiFetch } from './api-fetch.js'
import { backendHost, stopBundledBackend } from './backend.js'
import { packagedUpdateChannel } from './update-channel.js'
import { DesktopUpdateCoordinator } from './update-coordinator.js'
import { DesktopUpdatePreparationError } from './update-error.js'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.js'
import { DesktopUpdateSettings, type DesktopUpdateConfigVersion } from './update-settings.js'
import { setInstallerOwnsQuit } from './quit-state.js'
import { scope } from './log.js'

const log = scope('update')

/** Channel main pushes update state on; the preload exposes it as an event. */
export const UPDATE_STATE_CHANNEL = 'update:state'

interface AgentCheckReply {
  readonly id: string
  readonly currentVersion: string
  readonly availableVersion?: string
  readonly updatable?: boolean
  readonly message?: string
}

interface AgentPrepareReply {
  readonly id: string
  readonly version: string
  readonly ready: boolean
  readonly message?: string
}

interface AgentApplyReply {
  readonly id: string
  readonly version: string
  readonly applied: boolean
  readonly restartRequired?: boolean
  readonly message?: string
}

interface StartOptions {
  /** The local backend origin the agent update routes live on. */
  readonly baseUrl: string
  /** False for remote/adopted backends: the agent layer is not this shell's to update. */
  readonly localBackend: boolean
}

let coordinator: DesktopUpdateCoordinator | undefined
let schedule: DesktopUpdateSchedule | undefined
let settings: DesktopUpdateSettings | undefined
let channel: DesktopUpdateChannel = 'nightly'
let configVersion: DesktopUpdateConfigVersion = '0'
let unlocked = false
let agent: DesktopAgentUpdateState = { phase: 'idle' }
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

function decorate(state: DesktopUpdateState): DesktopUpdateState {
  return { ...state, channel, available: autoUpdateAvailable(), agent }
}

/** Combine the desktop release state with the agent layer's state: when lucky
 *  itself is idle, an agent-only update drives the visible phase and version. */
function snapshot(): DesktopUpdateState {
  const lucky = coordinator?.state ?? { phase: 'idle' as const }
  const state = decorate(lucky)
  if (['checking', 'downloading', 'verifying', 'installing'].includes(lucky.phase) || lucky.phase === 'error') return state
  if (agent.phase === 'installing') {
    return { ...state, phase: 'installing', version: state.version ?? agent.availableVersion }
  }
  if (agent.phase === 'available' && lucky.phase === 'idle') {
    return { ...state, phase: 'available', version: agent.availableVersion }
  }
  if (agent.phase === 'downloading') {
    return { ...state, phase: 'downloading', version: state.version ?? agent.availableVersion }
  }
  if (agent.phase === 'ready' && lucky.phase === 'idle') {
    return { ...state, phase: 'ready', version: agent.availableVersion ?? state.version }
  }
  return state
}

function broadcast(): void {
  const state = snapshot()
  log.info(`${state.phase}${state.version === undefined ? '' : ` ${state.version}`}${state.percent === undefined ? '' : ` ${Math.round(state.percent)}%`}${agent.phase === 'idle' ? '' : ` · agent ${agent.phase}`}`)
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

async function agentRequest<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  if (agentBaseUrl === undefined) throw new Error('desktop update: backend base URL is unavailable')
  const response = await apiFetch(`${agentBaseUrl}/api/v1/agent-update${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const payload = await response.json().catch(() => null) as (T & { error?: unknown }) | null
  if (!response.ok || payload === null) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `agent update HTTP ${String(response.status)}`)
  }
  return payload
}

async function checkAgent(manual: boolean): Promise<void> {
  if (!agentLocal || agentBaseUrl === undefined) return
  if (!manual && backendHost() === undefined) return
  agent = { ...agent, phase: 'checking' }
  broadcast()
  try {
    const result = await agentRequest<AgentCheckReply>('/check', { channel }, 40_000)
    agent = {
      id: result.id,
      version: result.currentVersion,
      ...(result.availableVersion === undefined ? {} : { availableVersion: result.availableVersion }),
      ...(result.updatable === undefined ? {} : { updatable: result.updatable }),
      phase: result.availableVersion === undefined ? 'idle' : 'available',
      ...(result.message === undefined ? {} : { message: result.message }),
    }
  } catch (error) {
    agent = { ...agent, phase: manual ? 'error' : 'idle', message: errorMessage(error) }
  }
  broadcast()
}

async function prepareAgent(version: string): Promise<void> {
  agent = { ...agent, phase: 'downloading', availableVersion: version, message: undefined }
  broadcast()
  try {
    const result = await agentRequest<AgentPrepareReply>('/prepare', { version }, 600_000)
    agent = {
      ...agent,
      id: result.id,
      phase: result.ready ? 'ready' : 'error',
      ...(result.message === undefined ? {} : { message: result.message }),
    }
  } catch (error) {
    agent = { ...agent, phase: 'error', message: errorMessage(error) }
  }
  broadcast()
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
 * Arm the packaged app's update loop. Automatic checks discover versions but
 * never download; a check runs at launch, on focus and on resume.
 * @returns A disposer that detaches every listener and timer.
 */
export function startAutoUpdate(options: StartOptions): Promise<() => void> {
  agentBaseUrl = options.baseUrl
  agentLocal = options.localBackend
  agent = { phase: 'idle' }
  const packagedChannel = packagedUpdateChannel()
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
    )
    if (initial.kind === 'error') updates.suspendConfiguration(initial.error.message, 'startup')
    coordinator = updates
    polling = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))
    schedule = polling
  } else {
    coordinator = undefined
    schedule = undefined
  }

  const check = (): void => {
    if (polling !== undefined) {
      void polling.check(false).catch((error: unknown) => {
        log.warn(`automatic update check failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    void checkAgent(false)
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
    coordinator = undefined
    schedule = undefined
    settings = undefined
    agent = { phase: 'idle' }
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
  if (schedule === undefined) {
    await checkAgent(true)
    return snapshot()
  }
  const [luckyResult] = await Promise.allSettled([schedule.check(true), checkAgent(true)])
  if (luckyResult.status === 'rejected') throw luckyResult.reason
  return snapshot()
}

/** Download the checked desktop release and, when offered, stage the agent layer. */
export async function downloadUpdate(version: string): Promise<DesktopUpdateState> {
  const luckyTarget = coordinator !== undefined
    && coordinator.state.phase === 'available' && coordinator.state.version === version
  const agentTarget = agent.phase === 'available' && agent.availableVersion !== undefined
  if (!luckyTarget && !agentTarget) return snapshot()
  const runs: Promise<unknown>[] = []
  if (luckyTarget && coordinator !== undefined) runs.push(coordinator.download(version))
  if (agentTarget && agent.availableVersion !== undefined) runs.push(prepareAgent(agent.availableVersion))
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
  const luckyReady = coordinator !== undefined
    && coordinator.state.phase === 'ready' && coordinator.state.version === version
  const agentReady = agent.phase === 'ready' && agent.availableVersion !== undefined
  if (agentReady && agent.availableVersion !== undefined) {
    agent = { ...agent, phase: 'installing' }
    broadcast()
    try {
      const result = await agentRequest<AgentApplyReply>('/apply', { version: agent.availableVersion }, 60_000)
      if (!result.applied) {
        agent = { ...agent, phase: 'error', message: result.message ?? 'agent update could not be applied' }
        broadcast()
        if (!luckyReady) return snapshot()
        throw new Error(result.message ?? 'agent update could not be applied')
      }
    } catch (error) {
      agent = { ...agent, phase: 'error', message: errorMessage(error) }
      broadcast()
      throw error
    }
  }
  if (luckyReady && coordinator !== undefined) {
    try {
      const state = await coordinator.install(version)
      if (state.phase !== 'installing') setInstallerOwnsQuit(false)
      return snapshot()
    } catch (error) {
      setInstallerOwnsQuit(false)
      throw error
    }
  }
  if (agentReady) {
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
  if (coordinator === undefined || settings === undefined) {
    if (settings !== undefined) settings.save(next)
    channel = next
    configVersion = '1'
    unlocked = true
    await checkAgent(true)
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
  await checkAgent(true)
  return snapshot()
}
