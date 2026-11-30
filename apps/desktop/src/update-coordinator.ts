/** Downloads and installs one version-bound Desktop release (dsh desktop's
 *  `update-coordinator`).
 *
 *  The state machine is dsh's, kept whole: a check that never downloads, a
 *  download that never installs, and an install that hands off to
 *  `quitAndInstall` only after the shell has released what it owns. What Lucky
 *  adds is the caller — `main.ts` drives check → download → install on its own
 *  so a packaged app updates without a dialog, which is why every transition
 *  here is a separate method rather than one `run()`. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { gt, valid } from 'semver'
import type { DesktopUpdateChannel, DesktopUpdateState } from '@lucky/contracts/update.js'
import { UpdateHttpExecutor } from './update-http-executor.js'
import { DesktopUpdatePreparationError } from './update-error.js'

const { autoUpdater } = electronUpdater

/** Owns one updater target until its download and installation settle. */
export class DesktopUpdateCoordinator {
  private current: DesktopUpdateState
  private channel: DesktopUpdateChannel
  private candidate: string | undefined
  private downloaded = false
  private disposed = false
  private checkOperation: Promise<DesktopUpdateState> | undefined
  private downloadOperation: Promise<DesktopUpdateState> | undefined
  private installOperation: Promise<DesktopUpdateState> | undefined

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.downloadOperation === undefined || this.downloaded) return
    const percent = Math.min(100, Math.max(0, progress.percent))
    this.setState({ phase: percent >= 100 ? 'verifying' : 'downloading', ...this.target(), percent })
  }

  private readonly onDownloaded = (info: UpdateInfo): void => {
    if (this.downloadOperation === undefined || info.version !== this.candidate) return
    this.downloaded = true
  }

  private readonly onError = (error: Error): void => {
    // Check/download promises own their failures. Installation can fail after quitAndInstall returns.
    if (this.current.phase === 'installing') {
      this.setState(this.failure(error, 'install'))
    }
  }

  /**
   * @param publish - Receives observable states for every Desktop window.
   * @param beforeRestart - Releases what the shell owns (locks admission, stops the backend it spawned) before the app quits to install.
   * @param updater - Process-owned Electron updater, replaceable at the test boundary.
   * @param enabled - Whether this process has a packaged update source.
   * @param currentVersion - Actual installed application version.
   */
  constructor(
    private readonly publish: (state: DesktopUpdateState) => DesktopUpdateState,
    private readonly beforeRestart: () => Promise<boolean>,
    private readonly updater: AppUpdater = autoUpdater,
    private readonly enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    private readonly currentVersion: () => string = () => app.getVersion(),
    channel: DesktopUpdateChannel = 'nightly',
  ) {
    this.channel = channel
    this.current = { phase: 'idle', channel, available: this.enabled() }
    if (updater === autoUpdater) {
      // electron-updater omits this internal transport property from its public declarations.
      const transportOwner = updater as AppUpdater & { httpExecutor: UpdateHttpExecutor }
      transportOwner.httpExecutor = new UpdateHttpExecutor(
        Number(process.env.LUCKY_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
    }
    this.updater.autoDownload = false
    // Installation is the shell's explicit `install()` action, never
    // electron-updater's implicit install-at-quit.
    this.updater.autoInstallOnAppQuit = false
    this.applyChannel()
    this.updater.on('download-progress', this.onProgress)
    this.updater.on('update-downloaded', this.onDownloaded)
    this.updater.on('error', this.onError)
  }

  /** Latest observable state; complete download identity remains main-process-owned. */
  get state(): DesktopUpdateState {
    return this.current
  }

  /**
   * Follow another feed. Only allowed between operations; a prepared target
   * belongs to the old channel and is discarded.
   * @param channel - Validated operator channel.
   * @returns The reset idle state.
   */
  setChannel(channel: DesktopUpdateChannel): DesktopUpdateState {
    this.assertLive()
    if (this.checkOperation !== undefined || this.downloadOperation !== undefined || this.installOperation !== undefined) {
      throw new Error('desktop update: cannot change channel while an operation is running')
    }
    this.channel = channel
    this.applyChannel()
    this.candidate = undefined
    this.downloaded = false
    return this.setState({ phase: 'idle', channel })
  }

  /**
   * Check metadata without downloading, joining any current check.
   * @returns The check result, or the current state when a transfer is already running.
   */
  async check(): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.downloadOperation !== undefined || this.installOperation !== undefined || this.downloaded) return this.current
    this.checkOperation ??= Promise.resolve().then(() => this.doCheck())
      .finally(() => { this.checkOperation = undefined })
    return this.checkOperation
  }

  /**
   * @param version - Version the caller believes is prepared; a stale value is refused.
   * @returns Download readiness or failure, without authorizing installation.
   */
  async download(version: string): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.downloaded || this.installOperation !== undefined) return this.current
    this.downloadOperation ??= Promise.resolve().then(async () => {
      await this.checkOperation
      this.assertLive()
      if (this.candidate === undefined) throw new Error('desktop update: no checked update is available')
      if (version !== this.candidate) throw new Error('desktop update: download request is stale')
      this.setState({ phase: 'downloading', version, percent: 0 })
      try {
        await this.updater.downloadUpdate()
        if (!this.downloaded) throw new Error('desktop update: platform preparation did not report readiness')
        return this.setState({ phase: 'ready', version })
      } catch (error) {
        this.downloaded = false
        return this.setState(this.failure(error, 'download'))
      }
    }).finally(() => { this.downloadOperation = undefined })
    return this.downloadOperation
  }

  /**
   * Install a prepared target.
   * @param version - Exact version to install, never a renderer-selected URL.
   * @returns Installation handoff or a recoverable preparation error.
   */
  async install(version: string): Promise<DesktopUpdateState> {
    this.assertLive()
    if (!this.downloaded || this.downloadOperation !== undefined || version !== this.candidate) {
      throw new Error('desktop update: confirmed target is not ready')
    }
    this.installOperation ??= Promise.resolve().then(async () => {
      this.setState({ phase: 'installing', version })
      try {
        if (!await this.beforeRestart()) return this.setState({ phase: 'ready', version })
        this.assertLive()
        // dsh's "install and restart": silent platform install, then relaunch
        // into the new version.
        this.updater.quitAndInstall(true, true)
        return this.current
      } catch (error) {
        if (this.current.phase === 'error' && this.current.failedOperation === 'install') return this.current
        return this.setState(this.failure(error, 'install'))
      }
    }).finally(() => { this.installOperation = undefined })
    return this.installOperation
  }

  /** Remove owned listeners and prevent pending library operations from publishing into closed UI. */
  dispose(): void {
    this.disposed = true
    this.updater.off('download-progress', this.onProgress)
    this.updater.off('update-downloaded', this.onDownloaded)
    // Pending updater promises can still emit EventEmitter errors during shutdown.
    void Promise.allSettled([this.checkOperation, this.downloadOperation, this.installOperation])
      .then(() => { this.updater.off('error', this.onError) })
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('desktop update: coordinator is disposed')
  }

  private applyChannel(): void {
    this.updater.channel = this.channel
    // electron-updater's channel setter enables downgrades.
    this.updater.allowDowngrade = false
    this.updater.allowPrerelease = true
  }

  private setState(state: DesktopUpdateState): DesktopUpdateState {
    const next = { available: this.enabled(), channel: this.channel, ...state }
    if (!this.disposed) {
      this.current = next
      this.publish(next)
    }
    return next
  }

  private failure(error: unknown, failedOperation: 'check' | 'download' | 'install'): DesktopUpdateState {
    return {
      phase: 'error',
      ...this.target(),
      failedOperation,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof DesktopUpdatePreparationError
        ? {
          preparationFailure: error.kind,
          ...(error.technicalDetails === undefined ? {} : { technicalDetails: error.technicalDetails }),
        }
        : {}),
    }
  }

  private target(): { version?: string } {
    return this.candidate === undefined ? {} : { version: this.candidate }
  }

  private async doCheck(): Promise<DesktopUpdateState> {
    try {
      this.assertLive()
      if (!this.enabled()) throw new Error('desktop update: this application has no packaged update source')
      const result = await this.updater.checkForUpdates()
      if (result === null) throw new Error('desktop update: no check result was returned')
      const version = result.updateInfo.version
      if (valid(version) === null) throw new Error('desktop update: feed version is invalid')
      this.candidate = result.isUpdateAvailable && gt(version, this.currentVersion()) ? version : undefined
      return this.setState(this.candidate === undefined ? { phase: 'idle' } : { phase: 'available', version })
    } catch (error) {
      return this.failure(error, 'check')
    }
  }
}
