// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StoresProvider } from '@lucky/client-runtime/stores/index.js'

const h = vi.hoisted(() => ({
  exportConfig: vi.fn(),
  getSettings: vi.fn(),
  getBackendUrl: vi.fn(),
  handler: undefined as undefined | ((event: string, payload: unknown) => void),
}))

vi.mock('animejs', () => ({ animate: () => undefined, stagger: () => undefined }))
vi.mock('@lucky/client-runtime/apis/events.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    h.handler = onEvent
    return () => { h.handler = undefined }
  },
}))
vi.mock('@lucky/client-runtime/apis/config.js', () => ({ exportConfig: h.exportConfig }))
vi.mock('@lucky/client-runtime/apis/base.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/apis/base.js')>()
  return { ...actual, getBackendUrl: h.getBackendUrl }
})
vi.mock('@lucky/client-runtime/stores/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/stores/index.js')>()
  return { ...actual, getSettings: h.getSettings }
})

const { BackendPanel } = await import('@lucky/ui-settings-backend/backend-panel.js')

afterEach(() => {
  cleanup()
  h.handler = undefined
  document.body.replaceChildren()
  vi.clearAllMocks()
})

void describe('BackendPanel', () => {
  it('re-probes backend config on gateway.ready / config.changed instead of a backoff timer', async () => {
    h.getSettings.mockResolvedValue({
      alwaysOnTop: false,
      ttsEnabled: false,
      autoPlayTTS: false,
      ttsSpeed: 1,
      ttsVolume: 0.8,
      voiceInput: { enabled: false, modelId: '', hotkey: '', autoSend: false },
      chatInputIdleMs: 2000,
      sessionId: 'main',
      baseUrl: '',
    })
    h.getBackendUrl.mockResolvedValue('http://127.0.0.1:14521')
    h.exportConfig
      .mockResolvedValueOnce({ ok: false, status: 0, error: 'offline' })
      .mockResolvedValueOnce({ ok: true, data: { api: { port: 14521 } } })
      .mockResolvedValueOnce({ ok: true, data: { api: { port: 14522 } } })

    render(
      <StoresProvider>
        <BackendPanel />
      </StoresProvider>,
    )
    fireEvent.click(screen.getByRole('tab', { name: '后端 Config' }))
    expect(await screen.findByText('无法连接后端')).toBeTruthy()
    await waitFor(() => { expect(typeof h.handler).toBe('function') })
    expect(h.exportConfig).toHaveBeenCalledTimes(1)

    h.handler?.('gateway.ready', {})
    await waitFor(() => { expect(h.exportConfig).toHaveBeenCalledTimes(2) })
    expect(await screen.findByText('14521')).toBeTruthy()

    h.handler?.('config.changed', {})
    await waitFor(() => { expect(h.exportConfig).toHaveBeenCalledTimes(3) })
    expect(await screen.findByText('14522')).toBeTruthy()
  })
})
