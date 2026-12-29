import { describe, expect, it } from 'vitest'
import { placeTrayMenu } from '@lucky/contracts/tray.js'

const workArea = { x: 0, y: 0, width: 1920, height: 1040 }

describe('tray menu placement', () => {
  it('fills the window with the menu anchored at the tray icon right/bottom edge', () => {
    const placed = placeTrayMenu({ right: 1880, bottom: 1040 }, { width: 220, height: 180 }, workArea)
    expect(placed).toEqual({
      x: 1880 - 220,
      y: 1040 - 180,
      width: 220,
      height: 180,
    })
  })

  it('keeps the right edge fixed while a left submenu widens the window', () => {
    const single = placeTrayMenu({ right: 1880, bottom: 1040 }, { width: 220, height: 180 }, workArea)
    const withSubmenu = placeTrayMenu({ right: 1880, bottom: 1040 }, { width: 420, height: 180 }, workArea)
    expect(single.x + single.width).toBe(withSubmenu.x + withSubmenu.width)
    expect(withSubmenu.x).toBeLessThan(single.x)
  })

  it('clamps into the work area on every edge', () => {
    expect(placeTrayMenu({ right: 100, bottom: 120 }, { width: 300, height: 400 }, workArea)).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 400,
    })
    expect(placeTrayMenu({ right: 3000, bottom: 2000 }, { width: 300, height: 400 }, workArea)).toEqual({
      x: 1620,
      y: 640,
      width: 300,
      height: 400,
    })
  })
})
