import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Rectangle } from 'electron'

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {} }))

const { parkWindowOffscreen, WINDOW_PARK_POSITION } = await import('lucky-live2d/window-control.js')

const BOUNDS: Rectangle = { x: 1748, y: 724, width: 280, height: 360 }

function fakeWindow(bounds: Rectangle, visible: boolean) {
  const calls: string[] = []
  return {
    calls,
    isVisible: () => visible,
    getBounds: () => ({ ...bounds }),
    setBounds: vi.fn((next: Rectangle) => {
      calls.push(`setBounds:${next.x},${next.y},${next.width},${next.height}`)
    }),
    showInactive: vi.fn(() => {
      calls.push('showInactive')
    }),
  }
}

describe('pet window parking', () => {
  it('parks a shown window off-screen and returns its on-screen bounds', () => {
    const win = fakeWindow(BOUNDS, true)
    expect(parkWindowOffscreen(win as unknown as BrowserWindow)).toEqual(BOUNDS)
    expect(win.setBounds).toHaveBeenCalledWith({ ...BOUNDS, ...WINDOW_PARK_POSITION })
    expect(win.showInactive).not.toHaveBeenCalled()
  })

  it('shows a never-shown window at the park spot instead of hiding it', () => {
    const win = fakeWindow(BOUNDS, false)
    expect(parkWindowOffscreen(win as unknown as BrowserWindow)).toEqual(BOUNDS)
    expect(win.calls).toEqual(['setBounds:-32000,-32000,280,360', 'showInactive'])
  })
})
