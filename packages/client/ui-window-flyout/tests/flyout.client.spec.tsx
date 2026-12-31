// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { ModelInfo, Persona } from '@lucky/contracts/types.js'

const mocks = vi.hoisted(() => {
  const eventListeners: Array<(event: string, payload: unknown) => void> = []
  return {
    eventListeners,
    listPersonas: vi.fn<() => Promise<Persona[]>>(),
    currentPersona: vi.fn<() => Promise<Persona | null>>(),
    listLive2dModels: vi.fn<() => Promise<ModelInfo[]>>(),
    getSessionId: vi.fn(async () => 'main'),
    connectEvents: vi.fn((cb: (event: string, payload: unknown) => void) => {
      eventListeners.push(cb)
      return () => {
        const at = eventListeners.indexOf(cb)
        if (at !== -1) eventListeners.splice(at, 1)
      }
    }),
    closeFlyout: vi.fn(async () => true),
    resizeFlyout: vi.fn(async () => true),
  }
})

vi.mock('@lucky/client-runtime/apis/personas.js', () => ({
  listPersonas: mocks.listPersonas,
  currentPersona: mocks.currentPersona,
}))
vi.mock('@lucky/client-runtime/apis/live2d.js', () => ({
  listLive2dModels: mocks.listLive2dModels,
  live2dModel: vi.fn(async () => null),
  dispatchLive2D: vi.fn(async () => true),
}))
vi.mock('@lucky/client-runtime/apis/events.js', () => ({ connectEvents: mocks.connectEvents }))
vi.mock('@lucky/client-runtime/apis/base.js', () => ({ getSessionId: mocks.getSessionId }))
vi.mock('@lucky/client-runtime/stores/index.js', () => ({
  getSettings: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
}))
vi.mock('@lucky/client-runtime/host.js', () => ({
  shell: { flyout: { close: mocks.closeFlyout, resize: mocks.resizeFlyout, open: vi.fn() } },
  onShellEvent: () => () => undefined,
}))
vi.mock('@lucky/client-runtime/events/flyout-channel.js', () => ({ onFlyoutState: () => () => undefined }))
vi.mock('@lucky/client-runtime/events/persona-channel.js', () => ({ requestPersonaBind: vi.fn() }))

const { FlyoutRoot } = await import('@lucky/ui-window-flyout/flyout.js')

function persona(id: string, name: string, live2d_model?: string): Persona {
  return (live2d_model === undefined ? { id, name } : { id, name, live2d_model }) as Persona
}

const MODELS: ModelInfo[] = [
  { id: 'lucky/model', name: 'lucky/model' },
  { id: 'sese', name: 'sese' },
  { id: 'nested/inner', name: 'nested/inner' },
]

beforeEach(() => {
  mocks.listPersonas.mockResolvedValue([
    persona('lucky', 'LUCKY', 'lucky/model'),
    persona('sese', 'SESE', ''),
    persona('bare', 'BARE'),
    persona('ghost', 'GHOST', 'missing/model'),
    persona('nested', 'NESTED', ''),
  ])
  mocks.currentPersona.mockResolvedValue(persona('lucky', 'LUCKY', 'lucky/model'))
  mocks.listLive2dModels.mockResolvedValue(MODELS)
})

afterEach(() => {
  cleanup()
  mocks.eventListeners.length = 0
  vi.clearAllMocks()
})

describe('persona flyout', () => {
  it('lists only personas with a bound or id-matched installed model', async () => {
    render(<FlyoutRoot kind="personas" />)
    const rows = await screen.findAllByRole('menuitem')
    expect(rows.map(row => row.textContent)).toEqual(['LUCKY', 'SESE', 'NESTED'])
  })

  it('shows the empty state when no persona resolves to an installed model', async () => {
    mocks.listPersonas.mockResolvedValue([persona('bare', 'BARE'), persona('ghost', 'GHOST', 'missing/model')])
    render(<FlyoutRoot kind="personas" />)
    expect(await screen.findByText('暂无可用的 Live2D 角色')).toBeTruthy()
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0)
  })

  it('re-filters when the persona list or model tree changes', async () => {
    render(<FlyoutRoot kind="personas" />)
    await screen.findAllByRole('menuitem')
    mocks.listPersonas.mockResolvedValue([persona('lucky', 'LUCKY', 'lucky/model'), persona('fresh', 'FRESH', '')])
    mocks.listLive2dModels.mockResolvedValue([...MODELS, { id: 'fresh', name: 'fresh' }])
    act(() => {
      for (const cb of mocks.eventListeners) cb('live2d.changed', {})
    })
    await waitFor(() => {
      expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['LUCKY', 'FRESH'])
    })
  })
})
