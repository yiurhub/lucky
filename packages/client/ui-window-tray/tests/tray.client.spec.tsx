// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type { TrayMenuContext, TrayPanelProps } from '@lucky/client-runtime/plugins/host.js'

const mocks = vi.hoisted(() => {
  const openListeners: Array<(payload: unknown) => void> = []
  const activateListeners: Array<(payload: unknown) => void> = []
  const shell = {
    tray: {
      fit: vi.fn(async () => true),
      close: vi.fn(async () => true),
      state: vi.fn(async () => ({ open: true, petVisible: false, visible: {} })),
      ready: vi.fn(async () => true),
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
    activateListeners,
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
    const list = channel === 'tray:open' ? mocks.openListeners : channel === 'tray:activate' ? mocks.activateListeners : null
    if (list === null) return () => undefined
    list.push(cb)
    return () => {
      const at = list.indexOf(cb)
      if (at !== -1) list.splice(at, 1)
    }
  },
  openShellWindow: vi.fn(),
}))
vi.mock('@lucky/client-runtime/remote/index.js', () => ({ invoke: mocks.invoke }))

const { trayClick, trayItems, trayMenuConfig } = await import('@lucky/client-runtime/plugins/host.js')
const { TrayMenu } = await import('@lucky/ui-window-tray/tray.js')

const disposers: Array<() => void> = []

beforeEach(() => {
  mocks.openListeners.length = 0
  mocks.activateListeners.length = 0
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
      label: (context: TrayMenuContext) => context.petVisible ? '隐藏角色' : '显示角色',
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
    expect(screen.getByRole('menuitem', { name: '显示角色' })).toBeTruthy()
    expect(screen.getByTestId('pet-icon').getAttribute('data-size')).toBe('14')
    expect(screen.getByTestId('console-icon')).toBeTruthy()
    expect(screen.getAllByRole('separator').length).toBeGreaterThanOrEqual(1)
    expect(mocks.shell.tray.fit).toHaveBeenCalledWith(240, 180)
    fireEvent.click(screen.getByRole('menuitem', { name: '显示角色' }))
    await waitFor(() => { expect(mocks.shell.window.setPetVisible).toHaveBeenCalledWith(true) })

    // Window shown → the same row becomes the hide action and hides it.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: true, visible: {} }) })
    const hideRow = await screen.findByRole('menuitem', { name: '隐藏角色' })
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

  it('runs the plugin-registered tray click action when the shell activates the icon', async () => {
    const run = vi.fn()
    disposers.push(trayClick.register('core:agents', { run }))
    render(<TrayMenu />)
    await waitFor(() => { expect(mocks.shell.tray.ready).toHaveBeenCalled() })
    const listeners = mocks.activateListeners
    expect(listeners.length).toBeGreaterThan(0)
    listeners.forEach((cb) => { cb({ petVisible: true, visible: { console: true } }) })
    expect(run).toHaveBeenCalledOnce()
    const context = run.mock.calls[0]?.[0] as TrayMenuContext
    expect(context.petVisible).toBe(true)
    expect(context.isVisible('console')).toBe(true)
    expect(context.isVisible('agents')).toBe(false)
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

  it('passes petAvailable from the shell state so the pet row hides without a model', async () => {
    disposers.push(trayItems.register('core:pet', {
      group: 'windows',
      order: 10,
      label: '显示角色',
      visible: (context: TrayMenuContext) =>
        (context as TrayMenuContext & { readonly petAvailable?: boolean }).petAvailable === true,
      run: (context: TrayMenuContext) => { void mocks.shell.window.setPetVisible(!context.petVisible) },
    }))
    render(<TrayMenu />)
    await waitFor(() => { expect(mocks.invoke).toHaveBeenCalledWith('tray.menu', {}) })
    expect(screen.queryByRole('menuitem', { name: '显示角色' })).toBeNull()

    mocks.openListeners.forEach((cb) => { cb({ petVisible: false, visible: {}, petAvailable: false }) })
    expect(screen.queryByRole('menuitem', { name: '显示角色' })).toBeNull()

    mocks.openListeners.forEach((cb) => { cb({ petVisible: false, visible: {}, petAvailable: true }) })
    const row = await screen.findByRole('menuitem', { name: '显示角色' })
    fireEvent.click(row)
    await waitFor(() => { expect(mocks.shell.window.setPetVisible).toHaveBeenCalledWith(true) })
  })
})
