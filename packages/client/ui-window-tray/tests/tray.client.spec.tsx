// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type { TrayMenuContext, TrayPanelProps } from '@lucky/client-runtime/plugins/host.js'

const mocks = vi.hoisted(() => {
  const openListeners: Array<(payload: unknown) => void> = []
  const shell = {
    tray: {
      fit: vi.fn(async () => true),
      close: vi.fn(async () => true),
      state: vi.fn(async () => ({ open: true, petVisible: false, visible: {} })),
    },
    window: {
      showPet: vi.fn(async () => undefined),
      setPetVisible: vi.fn(async () => undefined),
      open: vi.fn(async () => true),
    },
    app: { quit: vi.fn(async () => undefined) },
  }
  return {
    shell,
    openListeners,
    invoke: vi.fn(async (endpoint: string, input: Record<string, unknown>) => {
      void input
      if (endpoint === 'tray.menu') return { items: [] as TrayMenuItem[] }
      return { ok: true }
    }),
  }
})

vi.mock('@lucky/client-runtime/host.js', () => ({
  shell: mocks.shell,
  onShellEvent: (channel: string, cb: (payload: unknown) => void) => {
    if (channel === 'tray:open') mocks.openListeners.push(cb)
    return () => {
      const at = mocks.openListeners.indexOf(cb)
      if (at !== -1) mocks.openListeners.splice(at, 1)
    }
  },
  openShellWindow: vi.fn(),
}))
vi.mock('@lucky/client-runtime/remote/index.js', () => ({ invoke: mocks.invoke }))

const { trayItems, trayMenuConfig } = await import('@lucky/client-runtime/plugins/host.js')
const { TrayMenu } = await import('@lucky/ui-window-tray/tray.js')

const disposers: Array<() => void> = []

beforeEach(() => {
  mocks.openListeners.length = 0
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 240 })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 180 })
})

afterEach(() => {
  cleanup()
  for (const dispose of disposers.splice(0)) dispose()
  vi.clearAllMocks()
  mocks.shell.tray.state.mockResolvedValue({ open: true, petVisible: false, visible: {} })
  mocks.invoke.mockImplementation(async (endpoint: string) => {
    if (endpoint === 'tray.menu') return { items: [] as TrayMenuItem[] }
    return { ok: true }
  })
})

describe('TrayMenu', () => {
  it('renders icon components, fits the shell and toggles the live2d show/hide row', async () => {
    const PetIcon = ({ size }: { size?: number }): React.JSX.Element => (
      <span data-testid="pet-icon" data-size={size} />
    )
    disposers.push(trayItems.register('core:pet', {
      group: 'windows',
      order: 10,
      icon: PetIcon,
      label: (context: TrayMenuContext) => context.petVisible ? '隐藏 Live2D 窗口' : '显示 Live2D 窗口',
      run: (context: TrayMenuContext) => { void mocks.shell.window.setPetVisible(!context.petVisible) },
    }))
    disposers.push(trayItems.register('core:console', {
      group: 'windows',
      order: 20,
      icon: <span data-testid="console-icon" />,
      label: '控制台',
      run: vi.fn(),
    }))
    mocks.invoke.mockImplementation(async (endpoint: string) => {
      if (endpoint === 'tray.menu') {
        return { items: [{ id: 'p:hello', label: 'Hello', icon: 'sparkles' }] }
      }
      return { ok: true }
    })

    render(<TrayMenu />)
    await waitFor(() => { expect(mocks.shell.tray.fit).toHaveBeenCalledWith(240, 180) })
    await waitFor(() => { expect(screen.getByText('Hello')).toBeTruthy() })
    expect(screen.getByRole('menuitem', { name: '显示 Live2D 窗口' })).toBeTruthy()
    expect(screen.getByTestId('pet-icon').getAttribute('data-size')).toBe('14')
    expect(screen.getByTestId('console-icon')).toBeTruthy()
    expect(screen.getAllByRole('separator').length).toBeGreaterThanOrEqual(1)
    expect(mocks.shell.tray.fit).toHaveBeenCalledWith(240, 180)
    fireEvent.click(screen.getByRole('menuitem', { name: '显示 Live2D 窗口' }))
    await waitFor(() => { expect(mocks.shell.window.setPetVisible).toHaveBeenCalledWith(true) })

    // Window shown → the same row becomes the hide action and hides it.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: true, visible: {} }) })
    const hideRow = await screen.findByRole('menuitem', { name: '隐藏 Live2D 窗口' })
    expect(screen.getByRole('menuitem', { name: '控制台' })).toBeTruthy()
    fireEvent.click(hideRow)
    await waitFor(() => { expect(mocks.shell.window.setPetVisible).toHaveBeenCalledWith(false) })
  })

  it('renders a plugin level-2 panel component to the left of the level-1 panel', async () => {
    const Panel = ({ close, context }: TrayPanelProps): React.JSX.Element => (
      <div data-testid="custom-panel" data-pet={String(context.petVisible)}>
        <button type="button" role="menuitem" onClick={() => { close() }}>自定义操作</button>
      </div>
    )
    disposers.push(trayItems.register('p:more', {
      group: 'plugins',
      order: 100,
      label: '更多',
      panel: Panel,
    }))
    mocks.invoke.mockImplementation(async (endpoint: string) => {
      if (endpoint === 'tray.menu') return { items: [{ id: 'p:host', label: 'Host' }] }
      return { ok: true }
    })

    render(<TrayMenu />)
    await waitFor(() => { expect(mocks.shell.tray.fit).toHaveBeenCalled() })
    await waitFor(() => { expect(screen.getByText('Host')).toBeTruthy() })
    fireEvent.click(await screen.findByRole('menuitem', { name: '更多' }))

    const panels = screen.getAllByRole('menu')
    expect(panels).toHaveLength(2)
    expect(panels[0]?.hasAttribute('data-submenu')).toBe(true)
    expect(screen.getByTestId('custom-panel').getAttribute('data-pet')).toBe('false')

    fireEvent.click(screen.getByRole('menuitem', { name: '自定义操作' }))
    await waitFor(() => { expect(mocks.shell.tray.close).toHaveBeenCalled() })

    // Host level-1 row click round-trips by id.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: true, visible: {} }) })
    await waitFor(() => { expect(screen.queryByTestId('custom-panel')).toBeNull() })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Host' }))
    await waitFor(() => { expect(mocks.invoke).toHaveBeenCalledWith('tray.click', { id: 'p:host' }) })
  })

  it('supports fixed width and scale config without changing the rendered rows', async () => {
    disposers.push(trayMenuConfig.register('test', { width: 260, scale: 1.1 }))
    disposers.push(trayItems.register('p:row', { label: 'Row' }))
    const { container } = render(<TrayMenu />)
    await waitFor(() => { expect(mocks.shell.tray.fit).toHaveBeenCalled() })
    await screen.findByRole('menuitem', { name: 'Row' })
    const root = container.firstElementChild as HTMLElement
    expect(root.style.getPropertyValue('--tray-width')).toBe('260px')
    expect(root.style.getPropertyValue('--tray-scale')).toBe('1.1')
  })
})
