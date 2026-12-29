// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type { TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'

const mocks = vi.hoisted(() => {
  const openListeners: Array<(payload: unknown) => void> = []
  const shell = {
    tray: {
      fit: vi.fn(async () => true),
      close: vi.fn(async () => true),
      state: vi.fn(async () => ({ open: true, petVisible: false, visible: {} })),
    },
    window: { showPet: vi.fn(async () => undefined), open: vi.fn(async () => true) },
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
  it('renders window-plugin rows and host rows in groups, fits the shell and shows the pet row only when hidden', async () => {
    const PetIcon = ({ size }: { size?: number }): React.JSX.Element => (
      <span data-testid="pet-icon" data-size={size} />
    )
    disposers.push(trayItems.register('core:pet', {
      group: 'windows',
      order: 10,
      icon: PetIcon,
      label: '显示宠物',
      visible: (context: TrayMenuContext) => !context.petVisible,
      run: () => { void mocks.shell.window.showPet() },
    }))
    disposers.push(trayItems.register('core:console', {
      group: 'windows',
      order: 20,
      icon: 'console',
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
    await waitFor(() => { expect(screen.getByText('Hello')).toBeTruthy() })
    expect(screen.getByRole('menuitem', { name: '显示宠物' })).toBeTruthy()
    expect(screen.getByTestId('pet-icon').getAttribute('data-size')).toBe('16')
    expect(screen.getByRole('menuitem', { name: '控制台' })).toBeTruthy()
    expect(screen.getAllByRole('separator').length).toBeGreaterThanOrEqual(1)
    expect(mocks.shell.tray.fit).toHaveBeenCalledWith(240, 180)

    // Pet becomes visible → the live2d row hides.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: true, visible: {} }) })
    await waitFor(() => { expect(screen.queryByRole('menuitem', { name: '显示宠物' })).toBeNull() })
    expect(screen.getByRole('menuitem', { name: '控制台' })).toBeTruthy()

    // Pet hidden again → the row returns and runs showPet.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: false, visible: {} }) })
    const petRow = await screen.findByRole('menuitem', { name: '显示宠物' })
    fireEvent.click(petRow)
    expect(mocks.shell.window.showPet).toHaveBeenCalledOnce()
  })

  it('opens the level-2 submenu as a panel to the left of the level-1 panel and dispatches host child clicks', async () => {
    const run = vi.fn()
    disposers.push(trayItems.register('p:more', {
      group: 'plugins',
      order: 100,
      label: '更多',
      children: [
        { label: '动作 A', run },
        { label: '动作 B', type: 'checkbox', checked: true },
      ],
    }))
    mocks.invoke.mockImplementation(async (endpoint: string, input: Record<string, unknown>) => {
      if (endpoint === 'tray.menu') {
        return {
          items: [{
            id: 'p:host',
            label: 'Host',
            children: [{ id: 'p:host:child', label: 'Host Child' }],
          }],
        }
      }
      if (endpoint === 'tray.click') return { ok: input.id === 'p:host:child' }
      return { ok: true }
    })

    render(<TrayMenu />)
    const more = await screen.findByRole('menuitem', { name: '更多' })
    await waitFor(() => { expect(screen.getByText('Host')).toBeTruthy() })
    fireEvent.click(more)

    const panels = screen.getAllByRole('menu')
    expect(panels).toHaveLength(2)
    expect(panels[0]?.hasAttribute('data-submenu')).toBe(true)
    expect(screen.getByRole('menuitem', { name: '动作 A' })).toBeTruthy()
    expect(screen.getByRole('menuitemcheckbox', { name: '动作 B' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: '动作 A' }))
    expect(run).toHaveBeenCalledOnce()
    await waitFor(() => { expect(mocks.shell.tray.close).toHaveBeenCalled() })

    // Re-open via the shell event then exercise a host level-2 click.
    mocks.openListeners.forEach((cb) => { cb({ petVisible: true, visible: {} }) })
    const host = await screen.findByRole('menuitem', { name: 'Host' })
    fireEvent.click(host)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Host Child' }))
    await waitFor(() => { expect(mocks.invoke).toHaveBeenCalledWith('tray.click', { id: 'p:host:child' }) })
  })

  it('supports fixed width and scale config without changing the rendered rows', async () => {
    disposers.push(trayMenuConfig.register('test', { width: 260, scale: 1.1 }))
    disposers.push(trayItems.register('p:row', { label: 'Row' }))
    const { container } = render(<TrayMenu />)
    await screen.findByRole('menuitem', { name: 'Row' })
    const root = container.firstElementChild as HTMLElement
    expect(root.style.getPropertyValue('--tray-width')).toBe('260px')
    expect(root.style.getPropertyValue('--tray-scale')).toBe('1.1')
  })
})
