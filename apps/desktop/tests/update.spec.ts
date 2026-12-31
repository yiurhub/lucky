// Integration check for the desktop agent-update orchestration: dsh's
// schedule-driven automatic checks, guarded transfer state, pushed prepare
// progress, and the download → install → relaunch flow.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'

type RpcFn = (input: Record<string, unknown>) => Promise<unknown>

const h = vi.hoisted(() => ({
  userData: '',
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  powerListeners: new Map<string, (...args: unknown[]) => unknown>(),
  windowStates: [] as DesktopUpdateState[],
  rpc: {} as { check?: RpcFn; prepare?: RpcFn; apply?: RpcFn },
  backendHost: undefined as (() => unknown) | undefined,
  stopBundledBackend: undefined as (() => Promise<void>) | undefined,
  relaunch: undefined as (() => void) | undefined,
  exit: undefined as ((code: number) => void) | undefined,
  setInstallerOwnsQuit: undefined as ((owns: boolean) => void) | undefined,
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '1.0.0',
    getPath: () => h.userData,
    on: (event: string, handler: (...args: unknown[]) => unknown) => { h.listeners.set(event, handler) },
    off: (event: string) => { h.listeners.delete(event) },
    relaunch: () => { h.relaunch?.() },
    exit: (code: number) => { h.exit?.(code) },
  },
  BrowserWindow: {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, state: DesktopUpdateState) => {
          if (channel === 'update:state') h.windowStates.push(state)
        },
      },
    }],
  },
  powerMonitor: {
    on: (event: string, handler: (...args: unknown[]) => unknown) => { h.powerListeners.set(event, handler) },
    off: (event: string) => { h.powerListeners.delete(event) },
  },
}))

vi.mock('lucky-live2d/api-fetch.js', () => ({
  apiRpc: (_base: string, method: string, input: Record<string, unknown>) => {
    const fn = method === 'agentUpdate.check'
      ? h.rpc.check
      : method === 'agentUpdate.prepare'
        ? h.rpc.prepare
        : method === 'agentUpdate.apply' ? h.rpc.apply : undefined
    if (fn === undefined) throw new Error(`unexpected rpc ${method}`)
    return fn(input)
  },
  apiFetch: vi.fn(),
}))

vi.mock('lucky-live2d/backend.js', () => ({
  backendHost: () => h.backendHost?.(),
  stopBundledBackend: async () => { await h.stopBundledBackend?.() },
}))

vi.mock('lucky-live2d/update-channel.js', () => ({
  packagedUpdateChannel: () => 'nightly',
  packagedUpdateSource: () => 'default',
}))

vi.mock('lucky-live2d/update-coordinator.js', () => ({
  DesktopUpdateCoordinator: class {},
}))

vi.mock('lucky-live2d/quit-state.js', () => ({
  setInstallerOwnsQuit: (owns: boolean) => { h.setInstallerOwnsQuit?.(owns) },
}))

vi.mock('lucky-live2d/log.js', () => ({
  scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))

const {
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  refreshAgentUpdate,
  setUpdateChannel,
  startAutoUpdate,
} = await import('lucky-live2d/update.js')

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  closed = false

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }

  close(): void { this.closed = true }

  emitProgress(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ method: 'event', payload: { type: 'agentUpdate.progress', ...payload } }) })
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const roots: string[] = []
let dispose: (() => void) | undefined

beforeEach(() => {
  h.userData = mkdtempSync(join(tmpdir(), 'lucky-update-'))
  roots.push(h.userData)
  h.listeners.clear()
  h.powerListeners.clear()
  h.windowStates.length = 0
  h.rpc = {
    check: async () => ({ id: 'dsh', currentVersion: '0.4.0-rc.1', availableVersion: '0.5.0', updatable: true }),
    prepare: async ({ version }) => ({ id: 'dsh', version, ready: true }),
    apply: async ({ version }) => ({ id: 'dsh', version, applied: true, restartRequired: true }),
  }
  h.backendHost = () => ({
    inspectQuit: async () => ({ activeTasks: false, scheduledTasks: false }),
    updateTasks: async () => false,
  })
  h.stopBundledBackend = vi.fn(async () => {})
  h.relaunch = vi.fn()
  h.exit = vi.fn()
  h.setInstallerOwnsQuit = vi.fn()
  FakeWebSocket.instances = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  dispose?.()
  dispose = undefined
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function arm(): Promise<void> {
  dispose = await startAutoUpdate({ baseUrl: 'http://127.0.0.1:14521', localBackend: true })
}

describe('desktop agent update', () => {
  it('detects an agent-only update once through the dsh schedule, not on every focus', async () => {
    const check = vi.fn(async (_input: Record<string, unknown>) => ({
      id: 'dsh', currentVersion: '0.4.0-rc.1', availableVersion: '0.5.0', updatable: true,
    }))
    h.rpc.check = check
    await arm()
    await vi.waitFor(() => { expect(getUpdateState().phase).toBe('available') })
    expect(getUpdateState()).toMatchObject({ phase: 'available', version: '0.5.0', agent: { phase: 'available', availableVersion: '0.5.0' } })
    expect(check).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledWith({ channel: 'nightly' })

    h.listeners.get('browser-window-focus')?.()
    h.listeners.get('browser-window-focus')?.()
    h.powerListeners.get('resume')?.()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('downloads, reports pushed progress, and installs an agent-only update', async () => {
    const check = vi.fn(async (_input: Record<string, unknown>) => ({
      id: 'dsh', currentVersion: '0.4.0-rc.1', availableVersion: '0.5.0', updatable: true,
    }))
    const prepareDeferred = deferred<unknown>()
    const prepare = vi.fn(() => prepareDeferred.promise as Promise<unknown>)
    const apply = vi.fn(async ({ version }: Record<string, unknown>) => ({
      id: 'dsh', version, applied: true, restartRequired: true,
    }))
    h.rpc = { check, prepare, apply }
    await arm()
    await vi.waitFor(() => { expect(getUpdateState().phase).toBe('available') })

    const download = downloadUpdate('0.5.0')
    expect(getUpdateState()).toMatchObject({
      phase: 'downloading', version: '0.5.0', percent: 0, agent: { phase: 'downloading', percent: 0 },
    })
    expect(prepare).toHaveBeenCalledWith({ version: '0.5.0' })
    const socket = FakeWebSocket.instances[0]
    expect(socket).toBeDefined()
    socket?.emitProgress({ id: 'dsh', version: '0.5.0', percent: 42 })
    expect(getUpdateState()).toMatchObject({ phase: 'downloading', percent: 42 })
    expect(h.windowStates.at(-1)).toMatchObject({ phase: 'downloading', percent: 42 })

    // A focus check and UI check while staging must not re-check or clobber.
    h.listeners.get('browser-window-focus')?.()
    await refreshAgentUpdate()
    await checkForUpdates()
    expect(check).toHaveBeenCalledTimes(1)
    expect(getUpdateState()).toMatchObject({ phase: 'downloading', percent: 42 })

    prepareDeferred.resolve({ id: 'dsh', version: '0.5.0', ready: true })
    await download
    expect(getUpdateState()).toMatchObject({ phase: 'ready', version: '0.5.0' })
    expect(getUpdateState().agent).toMatchObject({ phase: 'ready', availableVersion: '0.5.0' })
    expect(socket?.closed).toBe(true)

    await checkForUpdates()
    expect(check).toHaveBeenCalledTimes(1)
    expect(getUpdateState().phase).toBe('ready')

    await installUpdate('0.5.0')
    expect(apply).toHaveBeenCalledWith({ version: '0.5.0' })
    expect(h.stopBundledBackend).toHaveBeenCalled()
    expect(h.relaunch).toHaveBeenCalled()
    expect(h.exit).toHaveBeenCalledWith(0)
  })

  it('surfaces a failed prepare and allows a retry', async () => {
    const prepare = vi.fn<(_input: Record<string, unknown>) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('HTTP 500'))
      .mockResolvedValueOnce({ id: 'dsh', version: '0.5.0', ready: true })
    h.rpc.prepare = prepare
    await arm()
    await vi.waitFor(() => { expect(getUpdateState().phase).toBe('available') })

    await downloadUpdate('0.5.0')
    expect(getUpdateState()).toMatchObject({
      phase: 'error', failedOperation: 'download', version: '0.5.0', message: 'HTTP 500',
    })
    expect(getUpdateState().agent).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(h.windowStates.at(-1)).toMatchObject({ phase: 'error', failedOperation: 'download', message: 'HTTP 500' })

    await downloadUpdate('0.5.0')
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(getUpdateState()).toMatchObject({ phase: 'ready', version: '0.5.0', agent: { phase: 'ready' } })
  })

  it('keeps an offered version across an automatic check failure and surfaces manual check errors', async () => {
    const check = vi.fn<(_input: Record<string, unknown>) => Promise<unknown>>()
      .mockResolvedValueOnce({ id: 'dsh', currentVersion: '0.4.0-rc.1', availableVersion: '0.5.0', updatable: true })
      .mockRejectedValue(new Error('registry unreachable'))
    h.rpc.check = check
    await arm()
    await vi.waitFor(() => { expect(getUpdateState().phase).toBe('available') })

    await refreshAgentUpdate()
    expect(getUpdateState()).toMatchObject({ phase: 'available', version: '0.5.0' })

    await checkForUpdates()
    expect(getUpdateState()).toMatchObject({ phase: 'error', failedOperation: 'check', message: 'registry unreachable' })
  })

  it('refuses a channel switch while an agent transfer is active', async () => {
    const prepareDeferred = deferred<unknown>()
    h.rpc.prepare = vi.fn(() => prepareDeferred.promise as Promise<unknown>)
    await arm()
    await vi.waitFor(() => { expect(getUpdateState().phase).toBe('available') })

    const download = downloadUpdate('0.5.0')
    await expect(setUpdateChannel('stable')).rejects.toThrow('in progress')
    expect(getUpdateState().phase).toBe('downloading')
    prepareDeferred.resolve({ id: 'dsh', version: '0.5.0', ready: true })
    await download
  })
})
