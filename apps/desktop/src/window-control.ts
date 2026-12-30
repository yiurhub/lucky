import { BrowserWindow, screen, type Rectangle } from 'electron'
import { WINDOW_LIMITS } from '@lucky/contracts/app-config.js'

/** Off-screen point Windows keeps parked (minimized) windows at. */
export const WINDOW_PARK_POSITION = { x: -32000, y: -32000 } as const

/** Park a transparent window off-screen without hiding it and return the
 *  bounds it occupied. Windows replays a DWM show transition whenever a
 *  transparent window goes hidden→shown; a shown window that is only moved
 *  never triggers one. */
export function parkWindowOffscreen(win: BrowserWindow): Rectangle {
  const bounds = win.getBounds()
  win.setBounds({ ...bounds, x: WINDOW_PARK_POSITION.x, y: WINDOW_PARK_POSITION.y })
  if (!win.isVisible()) win.showInactive()
  return bounds
}

/** Force a fresh composition frame without moving or resizing. `moveTop()` is
 *  SetWindowPos(HWND_TOP, SWP_SHOWWINDOW) on Windows — the SWP_SHOWWINDOW is
 *  what recomposites a layered transparent HWND, and invalidate() schedules
 *  the client repaint so an idle Live2D frame is actually produced. */
export function recompose(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible()) return
  win.moveTop()
  win.webContents.invalidate()
}

/** Re-assert the topmost bit and make Windows present the window again. */
export function keepTopmost(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible()) return
  win.setAlwaysOnTop(true)
  recompose(win)
}

export function setAlwaysOnTop(win: BrowserWindow, on: boolean): void {
  win.setAlwaysOnTop(on)
  // Keep the window recoverable. When the pet is NOT on-top it can sink
  // behind other windows on focus loss; without a taskbar entry the user
  // has no way to bring it back (no taskbar button, not in Alt+Tab). So
  // only hide it from the taskbar while it actually floats on top —
  // otherwise surface it so Alt+Tab / the taskbar can reach it.
  win.setSkipTaskbar(on)
  // The skipTaskbar style flip schedules no paint: a transparent window
  // comes back blank until something forces a frame (the pin-toggle
  // disappearance). Re-assert + recompose on both transitions.
  if (on) keepTopmost(win)
  else recompose(win)
}

export function setIgnoreMouseEvents(win: BrowserWindow, ignore: boolean, forward?: boolean): void {
  win.setIgnoreMouseEvents(ignore, forward ? { forward: true } : undefined)
}

export function close(win: BrowserWindow): void {
  win.close()
}

/**
 * Move the window to absolute (x, y), clamped to the work area, and
 * re-assert the EXACT width+height in the same setBounds call.
 *
 * CRITICAL: this is ABSOLUTE and never calls getPosition()/getBounds().
 * On Windows, transparent frameless windows drift in size on every
 * bounds change at non-100% DPI scaling, because each getBounds→setBounds
 * round-trip loses a fraction to DIP↔physical-pixel rounding. Feeding the
 * drifted position back in (which a relative moveBy does, by reading
 * getPosition each call) is what makes the window creep larger on every
 * mousemove. By taking an absolute target the caller tracks
 * authoritatively, there is no readback, so no feedback loop, so no drift.
 *
 * INSET is shared with the initial-placement edge offset so the
 * clamp doesn't suddenly push the window inward on the first pixel
 * of drag (the initial position is only `edgeOffset` from the
 * corner on two sides, but the clamp forces all four sides inward).
 */
export function moveToClamped(win: BrowserWindow, x: number, y: number, forceW: number, forceH: number): void {
  const display = screen.getDisplayMatching({ x, y, width: forceW, height: forceH })
  const { x: waX, y: waY, width: waW, height: waH } = display.workArea

  const INSET = WINDOW_LIMITS.edgeOffset

  const minX = waX + INSET
  const minY = waY + INSET
  const maxX = waX + waW - forceW - INSET
  const maxY = waY + waH - forceH - INSET

  // Round to whole DIP — fractional values are exactly what the DPI
  // round-trip mangles.
  const nx = Math.round(Math.max(minX, Math.min(maxX, x)))
  const ny = Math.round(Math.max(minY, Math.min(maxY, y)))

  win.setBounds({ x: nx, y: ny, width: forceW, height: forceH })
}

/** Resize the window to fit the Live2D model, clamped to WINDOW_LIMITS. */
export function resizeToFit(win: BrowserWindow, width: number, height: number): void {
  const display = screen.getPrimaryDisplay()
  const { width: sw, height: sh } = display.workAreaSize

  const w = Math.max(WINDOW_LIMITS.minW, Math.min(width, Math.floor(sw * WINDOW_LIMITS.maxRatio)))
  const h = Math.max(WINDOW_LIMITS.minH, Math.min(height, Math.floor(sh * WINDOW_LIMITS.maxRatio)))

  const [x, y] = win.getPosition()
  win.setBounds({ x, y, width: w, height: h })
}
