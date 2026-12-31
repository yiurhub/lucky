// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { TrayItem, TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'

const mocks = vi.hoisted(() => ({
  setPetVisible: vi.fn(async () => undefined),
  quit: vi.fn(async () => undefined),
}))

vi.mock('@lucky/client-runtime/host.js', () => ({
  shell: { window: { setPetVisible: mocks.setPetVisible } },
  quitApp: mocks.quit,
}))

const { apply } = await import('@lucky/ui-window-pet/client')

type GatedContext = TrayMenuContext & { readonly petAvailable: boolean }

function context(petAvailable: boolean, petVisible = false): GatedContext {
  return {
    petAvailable,
    petVisible,
    isVisible: name => name === 'pet' && petVisible,
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('pet tray row', () => {
  it('offers the show/hide row only while the bound persona has a model', async () => {
    const items = new Map<string, TrayItem>()
    const ctx = {
      windowName: 'tray',
      effect: (fn: () => unknown) => { fn() },
      trayItems: {
        register: (id: string, item: TrayItem) => {
          items.set(id, item)
          return () => { items.delete(id) }
        },
      },
    } as unknown as Context

    await apply(ctx)
    const row = items.get('core:pet')
    expect(row).toBeDefined()
    expect(row?.visible?.(context(false))).toBe(false)
    expect(row?.visible?.(context(true))).toBe(true)
  })

  it('toggles the window through the shell when available', async () => {
    const items = new Map<string, TrayItem>()
    const ctx = {
      windowName: 'tray',
      effect: (fn: () => unknown) => { fn() },
      trayItems: {
        register: (id: string, item: TrayItem) => {
          items.set(id, item)
          return () => { items.delete(id) }
        },
      },
    } as unknown as Context
    await apply(ctx)
    const row = items.get('core:pet')
    expect(row?.label?.(context(true, false))).toBe('显示角色')
    await row?.run?.(context(true, false))
    expect(mocks.setPetVisible).toHaveBeenCalledWith(true)
    await row?.run?.(context(true, true))
    expect(mocks.setPetVisible).toHaveBeenCalledWith(false)
  })
})
