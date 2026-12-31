// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { DesktopUpdateState } from '@lucky/contracts/update.js'
import { StoresProvider } from '@lucky/client-runtime/stores/index.js'

const h = vi.hoisted(() => {
  let listener: ((state: DesktopUpdateState) => void) | undefined
  const updates = {
    status: vi.fn<() => Promise<DesktopUpdateState>>(),
    check: vi.fn<() => Promise<DesktopUpdateState>>(),
    download: vi.fn<(version: string) => Promise<DesktopUpdateState>>(),
    install: vi.fn<(version: string) => Promise<DesktopUpdateState>>(),
    channel: {
      get: vi.fn<() => Promise<'nightly' | 'stable'>>(),
      set: vi.fn<(channel: 'nightly' | 'stable') => Promise<DesktopUpdateState>>(),
    },
    onState(cb: (state: DesktopUpdateState) => void): () => void {
      listener = cb
      return () => { if (listener === cb) listener = undefined }
    },
    emit(state: DesktopUpdateState): void { listener?.(state) },
  }
  return { updates }
})

vi.mock('@lucky/client-runtime/host.js', () => ({ shell: { updates: h.updates } }))

const { DesktopUpdateCard } = await import('@lucky/ui-settings-general/general/update-card.js')

const AGENT_AVAILABLE: DesktopUpdateState = {
  phase: 'available',
  version: '0.5.0',
  channel: 'nightly',
  available: false,
  agent: {
    id: 'dsh',
    version: '0.4.0-rc.1',
    availableVersion: '0.5.0',
    updatable: true,
    phase: 'available',
  },
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

function renderCard(): void {
  render(
    <StoresProvider>
      <DesktopUpdateCard />
    </StoresProvider>,
  )
}

describe('DesktopUpdateCard', () => {
  it('downloads an agent-only update, renders pushed progress, then installs', async () => {
    h.updates.status.mockResolvedValue(AGENT_AVAILABLE)
    h.updates.channel.get.mockResolvedValue('nightly')
    h.updates.download.mockResolvedValue(AGENT_AVAILABLE)
    h.updates.install.mockResolvedValue({ ...AGENT_AVAILABLE, phase: 'installing' })
    renderCard()

    const downloadButton = await screen.findByRole('button', { name: '下载' })
    expect(screen.getByText('可更新 v0.5.0（当前 v0.4.0-rc.1）')).toBeTruthy()
    fireEvent.click(downloadButton)
    expect(h.updates.download).toHaveBeenCalledWith('0.5.0')

    h.updates.emit({ ...AGENT_AVAILABLE, phase: 'downloading', percent: 30, agent: { ...AGENT_AVAILABLE.agent!, phase: 'downloading', percent: 30 } })
    expect(await screen.findByText('下载中 30%')).toBeTruthy()
    expect(screen.getByText('准备中 v0.5.0 30%')).toBeTruthy()
    expect(document.querySelectorAll('[data-loading-indicator]').length).toBeGreaterThanOrEqual(2)

    h.updates.emit({ ...AGENT_AVAILABLE, phase: 'downloading', percent: 70, agent: { ...AGENT_AVAILABLE.agent!, phase: 'downloading', percent: 70 } })
    expect(await screen.findByText('下载中 70%')).toBeTruthy()

    h.updates.emit({ ...AGENT_AVAILABLE, phase: 'ready', agent: { ...AGENT_AVAILABLE.agent!, phase: 'ready', percent: undefined } })
    await waitFor(() => { expect(screen.getByRole('button', { name: '安装并重启' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: '安装并重启' }))
    expect(h.updates.install).toHaveBeenCalledWith('0.5.0')
  })

  it('keeps the newer pushed state when an action reply is stale and surfaces action errors', async () => {
    const idle: DesktopUpdateState = {
      phase: 'idle',
      channel: 'nightly',
      available: false,
      agent: { id: 'dsh', version: '0.4.0-rc.1', phase: 'idle' },
    }
    h.updates.status.mockResolvedValue(AGENT_AVAILABLE)
    h.updates.channel.get.mockResolvedValue('nightly')
    const reply = deferred<DesktopUpdateState>()
    h.updates.download.mockReturnValue(reply.promise)
    renderCard()

    fireEvent.click(await screen.findByRole('button', { name: '下载' }))
    h.updates.emit({ ...AGENT_AVAILABLE, phase: 'downloading', percent: 40, agent: { ...AGENT_AVAILABLE.agent!, phase: 'downloading', percent: 40 } })
    expect(await screen.findByText('下载中 40%')).toBeTruthy()
    reply.resolve(AGENT_AVAILABLE)
    await waitFor(() => { expect(screen.getByText('下载中 40%')).toBeTruthy() })

    cleanup()
    h.updates.status.mockResolvedValue(idle)
    h.updates.check.mockRejectedValue(new Error('registry unreachable'))
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '检查更新' }))
    await waitFor(() => { expect(screen.getByText('registry unreachable')).toBeTruthy() })
    expect(h.updates.check).toHaveBeenCalledTimes(1)
  })

  it('retries a failed download with the offered version', async () => {
    const failed: DesktopUpdateState = {
      phase: 'error',
      version: '0.5.0',
      channel: 'nightly',
      available: false,
      failedOperation: 'download',
      message: 'HTTP 500',
      agent: {
        id: 'dsh',
        version: '0.4.0-rc.1',
        availableVersion: '0.5.0',
        phase: 'error',
        failedOperation: 'download',
        message: 'HTTP 500',
      },
    }
    h.updates.status.mockResolvedValue(failed)
    h.updates.channel.get.mockResolvedValue('nightly')
    h.updates.download.mockResolvedValue(failed)
    renderCard()

    expect(await screen.findByText('下载失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(h.updates.download).toHaveBeenCalledWith('0.5.0')
    expect(h.updates.check).not.toHaveBeenCalled()
  })
})
