// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Menu, MenuItem, MenuPanel, MenuSeparator, TrayMenu } from '@lucky/ui-primitives/menu.js'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('shared menu UI library', () => {
  it('renders panel rows on the dsh menu primitives (icon, check, danger, disabled, separator)', () => {
    const select = vi.fn()
    render(
      <MenuPanel role="menu" aria-label="demo">
        <MenuItem icon={<span data-testid="row-icon" />} checked onSelect={select}>勾选</MenuItem>
        <MenuSeparator />
        <MenuItem danger disabled onSelect={vi.fn()}>禁用</MenuItem>
      </MenuPanel>,
    )
    const rows = screen.getAllByRole('menuitem')
    expect(rows).toHaveLength(2)
    expect(screen.getByTestId('row-icon')).toBeTruthy()
    expect(rows[0]?.querySelector('svg[data-icon]')).toBeTruthy()
    expect(rows[1]?.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('separator')).toBeTruthy()
    fireEvent.click(rows[0]!)
    expect(select).toHaveBeenCalledOnce()
  })

  it('drops the previous open level-2 panel synchronously when the tray reopens', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 220 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 160 })
    const Panel = ({ close }: { close: () => void }): React.JSX.Element => (
      <MenuItem onSelect={close}>面板动作</MenuItem>
    )
    const sections = [{
      id: 'main',
      rows: [{ id: 'more', label: '更多', panel: Panel, enabled: true }],
    }]
    const { rerender } = render(
      <TrayMenu openTick={1} context={null} onClose={vi.fn()} sections={sections} />,
    )
    fireEvent.click(screen.getByRole('menuitem', { name: '更多' }))
    expect(screen.getAllByRole('menu')).toHaveLength(2)
    rerender(<TrayMenu openTick={2} context={null} onClose={vi.fn()} sections={sections} />)
    expect(screen.getAllByRole('menu')).toHaveLength(1)
  })

  it('leaves no row focused on open and moves into rows only on arrow keys', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 120 })
    render(
      <TrayMenu
        openTick={1}
        context={null}
        onClose={vi.fn()}
        sections={[{ id: 'main', rows: [{ id: 'a', label: '甲', enabled: true }, { id: 'b', label: '乙', enabled: true }] }]}
      />,
    )
    const first = screen.getByRole('menuitem', { name: '甲' })
    expect(document.activeElement).not.toBe(first)
    expect(first.className).not.toContain('selected')
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
  })

  it('closes the tray popup immediately while a row action is still pending', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 120 })
    const onClose = vi.fn()
    let settle: (() => void) | undefined
    const run = (): Promise<void> => new Promise<void>((resolve) => { settle = resolve })
    render(
      <TrayMenu
        openTick={1}
        context={null}
        onClose={onClose}
        sections={[{ id: 'main', rows: [{ id: 'quit', label: '退出', enabled: true, run }] }]}
      />,
    )
    fireEvent.click(screen.getByRole('menuitem', { name: '退出' }))
    expect(onClose).toHaveBeenCalledOnce()
    settle?.()
  })

  it('exposes the system tray menu as a distinct component with a left level-2 panel and fit reporting', async () => {
    expect(TrayMenu).not.toBe(Menu)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 260 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 190 })
    const onFit = vi.fn()
    const onClose = vi.fn()
    const run = vi.fn()

    const Panel = ({ close }: { close: () => void }): React.JSX.Element => (
      <>
        <MenuItem separatorBefore={false} onSelect={() => { run(); close() }}>面板动作</MenuItem>
        <MenuSeparator />
        <MenuItem disabled onSelect={vi.fn()}>不可用</MenuItem>
      </>
    )

    render(
      <TrayMenu
        openTick={1}
        context={{ petVisible: true }}
        onFit={onFit}
        onClose={onClose}
        sections={[
          {
            id: 'windows',
            rows: [
              { id: 'core:pet', label: '显示宠物', enabled: true },
              { id: 'core:panel', label: '自定义面板', panel: Panel, enabled: true },
            ],
          },
          { id: 'plugins', rows: [{ id: 'p:run', label: '直接动作', run, enabled: true }] },
        ]}
      />,
    )
    await waitFor(() => { expect(onFit).toHaveBeenCalledWith(260, 190) })
    fireEvent.click(screen.getByRole('menuitem', { name: '自定义面板' }))

    const panels = screen.getAllByRole('menu')
    expect(panels).toHaveLength(2)
    expect(panels[0]?.hasAttribute('data-submenu')).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: '面板动作' }))
    expect(run).toHaveBeenCalledOnce()

    fireEvent.keyDown(panels[0]!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})
