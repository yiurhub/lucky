// @vitest-environment jsdom
// General panel cwd row: re-reads workspaces on event-socket handshakes,
// config changes and client settings updates instead of a retry timer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { StoresProvider } from '@lucky/client-runtime/stores/index.js'

const h = vi.hoisted(() => ({
  getCwdConfig: vi.fn(),
  handler: undefined as undefined | ((event: string, payload: unknown) => void),
  settingsListeners: new Set<() => void>(),
}))

vi.mock('@lucky/client-runtime/apis/events.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    h.handler = onEvent
    return () => { h.handler = undefined }
  },
}))
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({
  invalidateSettingsCache: () => undefined,
  setSessionEffort: vi.fn(),
  getCwdConfig: h.getCwdConfig,
  setDefaultCwd: vi.fn(async () => ''),
  getLive2dPrompt: vi.fn(async () => ''),
  setLive2dPrompt: vi.fn(async () => ''),
}))
vi.mock('@lucky/client-runtime/apis/sessions.js', () => ({
  bindSession: vi.fn(),
  getActiveSessionId: vi.fn(async () => 'main'),
  getSession: vi.fn(async () => null),
  listSessions: vi.fn(async () => []),
}))
vi.mock('@lucky/client-runtime/stores/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/client-runtime/stores/index.js')>()
  return {
    ...actual,
    subscribeClientSettings: (cb: () => void) => {
      h.settingsListeners.add(cb)
      return () => { h.settingsListeners.delete(cb) }
    },
  }
})
vi.mock('@lucky/client-runtime/host.js', () => ({ shell: null }))
vi.mock('@lucky/ui-settings/panels.js', () => ({ useRefreshOnActivate: () => undefined }))
vi.mock('@lucky/ui-settings/appearance.js', () => ({
  useAppearance: () => ({ navMode: 'side', setNavMode: vi.fn() }),
}))
vi.mock('@lucky/ui-theme/theme.js', () => ({
  useOptionalTheme: () => ({ theme: 'system', setTheme: vi.fn() }),
}))
vi.mock('@lucky/ui-primitives/code-editor.js', () => ({ CodeEditor: () => null }))
vi.mock('@lucky/ui-settings-general/general/overview.js', () => ({ OverviewHero: () => null }))
vi.mock('@lucky/ui-settings-general/general/update-card.js', () => ({ DesktopUpdateCard: () => null }))
vi.mock('@lucky/ui-settings-general/general/voice-model-row.js', () => ({ VoiceModelList: () => null }))
vi.mock('@lucky/ui-settings-general/general/effort-ultracode.js', () => ({ EffortUltracode: () => null }))
vi.mock('@lucky/ui-settings-general/general/layout.js', () => ({
  GroupCard: ({ title, children }: { title?: string; children?: React.ReactNode }) => (
    <section data-title={title}>{children}</section>
  ),
  GroupRow: ({ status, children }: { status?: string; children?: React.ReactNode }) => (
    <div>{status}{children}</div>
  ),
}))

const { GeneralPanel } = await import('@lucky/ui-settings-general/general-panel.js')

afterEach(() => {
  cleanup()
  h.handler = undefined
  h.settingsListeners.clear()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

void describe('GeneralPanel cwd', () => {
  it('re-reads workspaces on gateway.ready, config.changed and settings updates', async () => {
    const one = [{ id: 'w1', path: '/w', title: 'W' }]
    const two = [...one, { id: 'w2', path: '/w2', title: 'W2' }]
    h.getCwdConfig
      .mockResolvedValueOnce({ cwd: '', workspaces: null })
      .mockResolvedValueOnce({ cwd: '/w', workspaces: one })
      .mockResolvedValueOnce({ cwd: '/w', workspaces: two })
      .mockResolvedValueOnce({ cwd: '/w', workspaces: one })

    render(
      <StoresProvider>
        <GeneralPanel />
      </StoresProvider>,
    )
    expect(await screen.findByText('agent 未就绪')).toBeTruthy()
    await waitFor(() => { expect(h.getCwdConfig).toHaveBeenCalledTimes(1) })
    await waitFor(() => { expect(typeof h.handler).toBe('function') })

    h.handler?.('gateway.ready', {})
    await waitFor(() => { expect(h.getCwdConfig).toHaveBeenCalledTimes(2) })
    expect(await screen.findByText('1 个工作区')).toBeTruthy()

    h.handler?.('config.changed', {})
    await waitFor(() => { expect(h.getCwdConfig).toHaveBeenCalledTimes(3) })
    expect(await screen.findByText('2 个工作区')).toBeTruthy()

    for (const cb of h.settingsListeners) cb()
    await waitFor(() => { expect(h.getCwdConfig).toHaveBeenCalledTimes(4) })
  })
})
