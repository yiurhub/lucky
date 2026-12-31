// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({
  getModelCatalog: vi.fn(),
  getCwdConfig: vi.fn(async () => ({ cwd: '', workspaces: null })),
  listSessions: vi.fn(async () => []),
  handler: undefined as undefined | ((event: string, payload: unknown) => void),
  health: [{ state: 'live', hostReady: true }, vi.fn()],
  ui: [{ settings: { sessionId: 'main' } }, vi.fn()],
  personas: [{ list: [] }, vi.fn()],
}))

vi.mock('@lucky/client-runtime/stores/index.js', () => ({
  useStores: () => ({ ui: h.ui, personas: h.personas, health: h.health }),
}))
vi.mock('@lucky/ui-settings/panels.js', () => ({
  useRefreshOnActivate: () => undefined,
  Page: 'sessions',
}))
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    h.handler = onEvent
    return () => { h.handler = undefined }
  },
  getCwdConfig: h.getCwdConfig,
  getModelCatalog: h.getModelCatalog,
  setSessionModel: vi.fn(),
}))
vi.mock('@lucky/client-runtime/apis/sessions.js', () => ({
  bindSession: vi.fn(),
  bindSessionPersona: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  getSessionStats: vi.fn(async () => null),
  listSessions: h.listSessions,
  openSessionInDsh: vi.fn(),
}))

const { SessionsPanel } = await import('@lucky/ui-settings-sessions/sessions-panel.js')

afterEach(() => {
  cleanup()
  h.handler = undefined
  document.body.replaceChildren()
  vi.clearAllMocks()
})

void describe('SessionsPanel model catalog', () => {
  it('keeps a null catalog until a host/config/WS event re-reads it, without a retry timer', async () => {
    h.getModelCatalog.mockResolvedValue(null)
    render(<SessionsPanel />)
    expect(await screen.findByText('还没有会话')).toBeTruthy()
    await waitFor(() => { expect(h.getModelCatalog.mock.calls.length).toBeGreaterThanOrEqual(2) })
    expect(typeof h.handler).toBe('function')
    const initial = h.getModelCatalog.mock.calls.length

    await new Promise((resolve) => { setTimeout(resolve, 1_100) })
    expect(h.getModelCatalog.mock.calls.length).toBe(initial)

    h.getModelCatalog.mockResolvedValue({
      default: { provider: 'p', model: 'm' },
      groups: [{ id: 'p', models: [{ id: 'm', name: 'ModelM' }] }],
      failures: [],
    })
    h.handler?.('gateway.ready', {})
    await waitFor(() => { expect(h.getModelCatalog.mock.calls.length).toBe(initial + 1) })

    h.handler?.('config.changed', {})
    await waitFor(() => { expect(h.getModelCatalog.mock.calls.length).toBe(initial + 2) })
  })
})
