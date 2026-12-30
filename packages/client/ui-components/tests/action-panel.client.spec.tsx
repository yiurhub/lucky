// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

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
      { id: 'core:persona', value: { label: '复制', icon: 'persona', run: copy } },
      { id: 'core:tts', value: { label: '朗读', icon: 'voice-on', run: speak, keepOpen: true } },
      { id: 'core:pin', value: { label: '隐藏', icon: 'close', run: vi.fn(), visible: () => false } },
    ]
    render(<ActionPanel />)
    const items = screen.getAllByRole('menuitem')
    expect(items.map(item => item.getAttribute('aria-label'))).toEqual(['复制', '朗读'])
    // The shared Tooltip supplies the visual tip; no native title may duplicate it.
    expect(items.map(item => item.getAttribute('title'))).toEqual([null, null])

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

  it('pins built-in functions and 退出, puts 更多 above 退出, and opens overflow actions in a column', async () => {
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 360 })
    const restore = vi.fn()
    const extra = vi.fn()
    const exit = vi.fn()
    store.actions = [
      { id: 'core:persona', value: { label: '角色', icon: 'persona', run: vi.fn() } },
      { id: 'core:tts', value: { label: '语音', icon: 'voice-on', run: vi.fn() } },
      { id: 'live2d:models', value: { label: '动作 / 表情', icon: 'sparkles', run: vi.fn() } },
      { id: 'live2d:expr-restore', value: { label: '撤销上一个叠加', icon: 'undo', run: restore } },
      { id: 'live2d:expr-reset', value: { label: '重置叠加回默认', icon: 'reset', run: vi.fn() } },
      { id: 'core:pin', value: { label: '置顶', icon: 'pin', run: vi.fn(), keepOpen: true } },
      { id: 'core:console', value: { label: '控制台', icon: 'console', run: vi.fn() } },
      { id: 'core:agents', value: { label: '智能体', icon: 'nav-agents', run: vi.fn() } },
      { id: 'plugin:extra', value: { label: '插件动作', icon: 'sparkles', run: extra } },
      { id: 'core:exit', value: { label: '退出', icon: 'exit', run: exit } },
    ]
    try {
      const { container } = render(<ActionPanel />)
      const labels = (): Array<string | null> =>
        screen.getAllByRole('menuitem').map(item => item.getAttribute('aria-label'))
      expect(labels()).toEqual(['角色', '语音', '动作 / 表情', '置顶', '控制台', '智能体', '更多', '退出'])
      const directLabels = (): Array<string | null> =>
        Array.from(container.querySelectorAll('.action-panel > .action-slot button'))
          .map(button => button.getAttribute('aria-label'))
      expect(directLabels()).toEqual(['角色', '语音', '动作 / 表情', '置顶', '控制台', '智能体', '更多', '退出'])
      expect(screen.queryByRole('menu', { name: '更多功能' })).toBeNull()

      fireEvent.click(screen.getByRole('menuitem', { name: '更多' }))
      const morePanel = screen.getByRole('menu', { name: '更多功能' })
      expect(within(morePanel).getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
        .toEqual(['撤销上一个叠加', '重置叠加回默认', '插件动作'])
      expect(directLabels().at(-1)).toBe('退出')
      expect(directLabels().at(-2)).toBe('更多')

      fireEvent.click(within(morePanel).getByRole('menuitem', { name: '插件动作' }))
      await waitFor(() => {
        expect(extra).toHaveBeenCalledOnce()
        expect(store.dispatchUI).toHaveBeenCalledWith({ type: 'set-show-menu', show: false, pos: null })
      })
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })

  it('orders entries by their declared action order', () => {
    store.actions = [
      { id: 'core:agents', value: { label: '智能体', icon: 'nav-agents', order: 60, run: vi.fn() } },
      { id: 'core:persona', value: { label: '角色', icon: 'persona', order: 10, run: vi.fn() } },
      { id: 'core:exit', value: { label: '退出', icon: 'exit', order: 100, run: vi.fn() } },
    ]
    render(<ActionPanel />)
    expect(screen.getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
      .toEqual(['角色', '智能体', '退出'])
  })

  it('hides 更多 when no visible overflow action exists', () => {
    store.actions = [
      { id: 'core:persona', value: { label: '角色', icon: 'persona', run: vi.fn() } },
      { id: 'live2d:expr-restore', value: { label: '撤销上一个叠加', icon: 'undo', run: vi.fn(), visible: () => false } },
      { id: 'core:exit', value: { label: '退出', icon: 'exit', run: vi.fn() } },
    ]
    render(<ActionPanel />)
    expect(screen.getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
      .toEqual(['角色', '退出'])
    expect(screen.queryByRole('menuitem', { name: '更多' })).toBeNull()
  })

  it('scrolls a long overflow column on wheel without pagination rows or a scrollbar', async () => {
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 360 })
    store.actions = [
      { id: 'core:persona', value: { label: '角色', icon: 'persona', run: vi.fn() } },
      ...Array.from({ length: 9 }, (_, index) => ({
        id: `plugin:a${index}`,
        value: { label: `扩展${index}`, icon: 'sparkles', run: vi.fn() },
      })),
      { id: 'core:exit', value: { label: '退出', icon: 'exit', run: vi.fn() } },
    ]
    try {
      const { container } = render(<ActionPanel />)
      fireEvent.click(screen.getByRole('menuitem', { name: '更多' }))
      const morePanel = screen.getByRole('menu', { name: '更多功能' })
      expect(within(morePanel).getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
        .toEqual(Array.from({ length: 9 }, (_, index) => `扩展${index}`))
      expect(within(morePanel).queryByRole('menuitem', { name: /上一页|下一页/u })).toBeNull()
      const list = container.querySelector('.action-panel-more-list') as HTMLElement
      expect(list.style.transform).toBe('translateY(0px)')
      fireEvent.wheel(morePanel, { deltaY: 100 })
      await waitFor(() => { expect(list.style.transform).toBe('translateY(-44px)') })
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })

  it('keeps the menu open for keepOpen actions and closes on Escape', async () => {
    const speak = vi.fn()
    store.actions = [{ id: 'core:tts', value: { label: '朗读', icon: 'voice-on', run: speak, keepOpen: true } }]
    render(<ActionPanel />)
    fireEvent.click(screen.getByRole('menuitem', { name: '朗读' }))
    await Promise.resolve()
    expect(speak).toHaveBeenCalledOnce()
    expect(store.dispatchUI).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(store.dispatchUI).toHaveBeenCalledWith({ type: 'set-show-menu', show: false, pos: null })
  })
})
