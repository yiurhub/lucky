// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

interface TestAction {
  label: string
  icon: string
  run: (ctx: unknown) => void | Promise<void>
  keepOpen?: boolean
  visible?: (ctx: unknown) => boolean
}

const store = vi.hoisted(() => ({
  showMenu: true,
  dispatchUI: vi.fn(),
  actions: [] as Array<{ id: string; value: TestAction }>,
}))

vi.mock('@lucky/client-runtime/stores/index.js', () => ({
  useUI: () => [{ showMenu: store.showMenu, settings: null }, store.dispatchUI],
  usePersonas: () => [{ current: null }, () => {}],
  useChatSelector: (selector: (state: { ttsEnabled: boolean }) => unknown) => selector({ ttsEnabled: false }),
}))
vi.mock('@lucky/client-runtime/plugins/host.js', () => ({ petActions: {} }))
vi.mock('@lucky/client-runtime/plugins/registry.js', () => ({ useRegistry: () => store.actions }))
vi.mock('@lucky/client-runtime/utils/animations/index.js', () => ({ animateIn: vi.fn() }))

const { ActionPanel } = await import('@lucky/ui-components/action-panel.js')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  store.showMenu = true
  store.actions = []
  vi.clearAllMocks()
})

describe('ActionPanel', () => {
  it('renders menu items, supports arrow/Home navigation and runs actions', async () => {
    const copy = vi.fn()
    const speak = vi.fn()
    store.actions = [
      { id: 'copy', value: { label: '复制', icon: 'persona', run: copy } },
      { id: 'speak', value: { label: '朗读', icon: 'voice-on', run: speak, keepOpen: true } },
      { id: 'hidden', value: { label: '隐藏', icon: 'close', run: vi.fn(), visible: () => false } },
    ]
    render(<ActionPanel />)
    const items = screen.getAllByRole('menuitem')
    expect(items.map(item => item.getAttribute('aria-label'))).toEqual(['复制', '朗读'])

    items[0].focus()
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(items[1], { key: 'Home' })
    expect(document.activeElement).toBe(items[0])

    fireEvent.click(items[0])
    await waitFor(() => {
      expect(copy).toHaveBeenCalledOnce()
      expect(store.dispatchUI).toHaveBeenCalledWith({ type: 'set-show-menu', show: false, pos: null })
    })
  })

  it('folds actions beyond the fitted slots into 更多 / 返回 pages instead of clipping', async () => {
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 360 })
    const runs = Array.from({ length: 9 }, () => vi.fn())
    store.actions = Array.from({ length: 9 }, (_, index) => ({
      id: `a${index}`,
      value: { label: `动作${index}`, icon: 'persona', run: runs[index]! },
    }))
    try {
      render(<ActionPanel />)
      expect(screen.getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
        .toEqual(['动作0', '动作1', '动作2', '动作3', '动作4', '动作5', '更多'])
      fireEvent.click(screen.getByRole('menuitem', { name: '更多' }))
      await waitFor(() => {
        expect(screen.getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
          .toEqual(['动作6', '动作7', '动作8', '返回'])
      })
      fireEvent.click(screen.getByRole('menuitem', { name: '动作8' }))
      await waitFor(() => { expect(runs[8]).toHaveBeenCalledOnce() })
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })

  it('keeps the menu open for keepOpen actions and closes on Escape', async () => {
    const speak = vi.fn()
    store.actions = [{ id: 'speak', value: { label: '朗读', icon: 'voice-on', run: speak, keepOpen: true } }]
    render(<ActionPanel />)
    fireEvent.click(screen.getByRole('menuitem', { name: '朗读' }))
    await Promise.resolve()
    expect(speak).toHaveBeenCalledOnce()
    expect(store.dispatchUI).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(store.dispatchUI).toHaveBeenCalledWith({ type: 'set-show-menu', show: false, pos: null })
  })
})
