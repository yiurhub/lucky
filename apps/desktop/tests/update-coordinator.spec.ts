import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '1.0.0',
    getPath: () => '/tmp/lucky-desktop-update-test',
  },
}))

vi.mock('electron-updater', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return { default: { autoUpdater: new Emitter() } }
})

const { DesktopUpdateCoordinator } = await import('lucky-live2d/update-coordinator.js')

function fakeUpdater(): EventEmitter & {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  channel: string | null
  allowDowngrade: boolean
  allowPrerelease: boolean
  checkForUpdates: ReturnType<typeof vi.fn>
  downloadUpdate: ReturnType<typeof vi.fn>
  quitAndInstall: ReturnType<typeof vi.fn>
} {
  const updater = new EventEmitter() as EventEmitter & {
    autoDownload: boolean
    autoInstallOnAppQuit: boolean
    channel: string | null
    allowDowngrade: boolean
    allowPrerelease: boolean
    checkForUpdates: ReturnType<typeof vi.fn>
    downloadUpdate: ReturnType<typeof vi.fn>
    quitAndInstall: ReturnType<typeof vi.fn>
  }
  Object.assign(updater, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    channel: null,
    allowDowngrade: true,
    allowPrerelease: false,
    checkForUpdates: vi.fn(async () => ({
      cancellationToken: { cancel: vi.fn() },
      updateInfo: { version: '1.1.0' } as UpdateInfo,
      isUpdateAvailable: true,
    })),
    downloadUpdate: vi.fn(async () => {
      updater.emit('download-progress', { percent: 55 } as ProgressInfo)
      updater.emit('update-downloaded', { version: '1.1.0' } as UpdateInfo)
      return ['/tmp/lucky-1.1.0.exe']
    }),
    quitAndInstall: vi.fn(),
  })
  return updater
}

const coordinators: Array<{ dispose(): void }> = []

afterEach(() => {
  for (const coordinator of coordinators.splice(0)) coordinator.dispose()
  vi.clearAllMocks()
})

describe('DesktopUpdateCoordinator lifecycle', () => {
  it('checks, downloads and installs one Lucky release carrying its dsh agent', async () => {
    const updater = fakeUpdater()
    const beforeRestart = vi.fn(async () => true)
    const states: DesktopUpdateState[] = []
    const coordinator = new DesktopUpdateCoordinator(
      (state) => { states.push(state); return state },
      beforeRestart,
      updater as object as AppUpdater,
      () => true,
      () => '1.0.0',
      undefined,
      'nightly',
      async () => {},
      () => ({ configVersion: '1', unlocked: true, bundledDshVersion: '0.4.0-rc.1' }),
      'default',
    )
    coordinators.push(coordinator)

    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(false)
    expect(coordinator.selectedChannel).toBe('nightly')
    expect(updater).toMatchObject({ channel: 'nightly', allowDowngrade: false, allowPrerelease: true })

    const checked = await coordinator.check(true)
    expect(checked).toEqual({ phase: 'available', version: '1.1.0' })
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()

    const revision = coordinator.revision
    const ready = await coordinator.download('1.1.0', revision)
    expect(ready).toEqual({ phase: 'ready', version: '1.1.0' })
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    expect(states.some(state => state.phase === 'downloading' && state.percent === 55)).toBe(true)

    const installing = await coordinator.install('1.1.0', revision)
    expect(installing).toEqual({ phase: 'installing', version: '1.1.0' })
    expect(beforeRestart).toHaveBeenCalledOnce()
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true)
  })

  it('keeps a ready update when restart preparation refuses the handoff', async () => {
    const updater = fakeUpdater()
    const coordinator = new DesktopUpdateCoordinator(
      state => state,
      async () => false,
      updater as object as AppUpdater,
      () => true,
      () => '1.0.0',
      undefined,
      'stable',
      async () => {},
    )
    coordinators.push(coordinator)

    await coordinator.check()
    const revision = coordinator.revision
    await coordinator.download('1.1.0', revision)
    const refused = await coordinator.install('1.1.0', revision)
    expect(refused).toEqual({ phase: 'ready', version: '1.1.0' })
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('rejects a stale download confirmation before touching the updater', async () => {
    const updater = fakeUpdater()
    const coordinator = new DesktopUpdateCoordinator(
      state => state,
      async () => true,
      updater as object as AppUpdater,
      () => true,
      () => '1.0.0',
    )
    coordinators.push(coordinator)

    await coordinator.check()
    await expect(coordinator.download('9.9.9')).rejects.toThrow('download confirmation is stale')
    expect(updater.downloadUpdate).not.toHaveBeenCalled()
  })
})
