/** Windows system tray: the always-present way back to the pet and the
 *  console. Right-click opens one shell-owned popup window (`tray.html`) whose
 *  rows are registered by window plugins (client registry) and host plugins
 *  (`tray.menu` RPC). The popup measures itself; the shell anchors it to the
 *  tray icon and keeps the right/bottom edge fixed while submenus expand left.
 *  Left-click brings the pet back. */
import { BrowserWindow, nativeImage, nativeTheme, screen, Tray, type Rectangle } from 'electron'
import {
  placeTrayMenu,
  type TrayAnchor,
  type TrayContextState,
  type TrayWindowState,
} from '@lucky/contracts/tray.js'
import { appUrl } from './web-document.js'
import { findPreloadScript, visibleWindowStates } from './window-registry.js'
import { scope } from './log.js'

const log = scope('tray')

export interface TrayActions {
  showPet(): void
  /** Whether the Live2D pet window is currently on screen. */
  isPetVisible(): boolean
}

/** Opaque fill matching the dsh menu surface (light/dark) — the frame is a
 *  native Win11 rounded frameless window, so its pixels fill the card. */
const MENU_SURFACE_LIGHT = '#fcfdfe'
const MENU_SURFACE_DARK = '#303136'
function menuBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? MENU_SURFACE_DARK : MENU_SURFACE_LIGHT
}

let tray: Tray | null = null
let actionsRef: TrayActions | null = null
let menuWin: BrowserWindow | null = null
let menuOpen = false
let anchor: TrayAnchor = { right: 0, bottom: 0 }
let shownAt = 0
let showFallback: NodeJS.Timeout | null = null
let lastFit: { width: number; height: number } | null = null

function clearFallback(): void {
  if (showFallback !== null) {
    clearTimeout(showFallback)
    showFallback = null
  }
}

function contextState(): TrayContextState {
  return {
    petVisible: actionsRef?.isPetVisible() ?? false,
    visible: visibleWindowStates(),
  }
}

function createMenuWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 320,
    height: 420,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: menuBackgroundColor(),
    roundedCorners: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    focusable: true,
    title: 'Lucky',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // The hidden popup must measure and re-fit the instant `tray:open`
      // arrives; hidden-window throttling would delay the first show.
      backgroundThrottling: false,
      preload: findPreloadScript(),
    },
  })
  win.on('blur', () => {
    if (!menuOpen || win.isDestroyed() || !win.isVisible()) return
    if (Date.now() - shownAt < 250) return
    closeTrayMenu()
  })
  const syncBackground = (): void => {
    if (!win.isDestroyed()) win.setBackgroundColor(menuBackgroundColor())
  }
  nativeTheme.on('updated', syncBackground)
  win.on('closed', () => {
    nativeTheme.off('updated', syncBackground)
    if (menuWin !== win) return
    menuWin = null
    menuOpen = false
    clearFallback()
  })
  void win.loadURL(appUrl({}, 'tray.html'))
  return win
}

function ensureMenuWindow(): BrowserWindow {
  if (menuWin && !menuWin.isDestroyed()) return menuWin
  menuWin = createMenuWindow()
  return menuWin
}

/** The tray icon's top-right corner; cursor fallback when bounds are absent. */
function anchorFrom(bounds: Rectangle | undefined): TrayAnchor {
  if (bounds !== undefined && bounds.width > 0 && bounds.height > 0) {
    return { right: bounds.x + bounds.width, bottom: bounds.y }
  }
  const cursor = screen.getCursorScreenPoint()
  return { right: cursor.x + 8, bottom: cursor.y - 4 }
}

function showAnchored(win: BrowserWindow, width: number, height: number): void {
  if (win.isDestroyed()) return
  const workArea = screen.getDisplayNearestPoint({ x: anchor.right, y: anchor.bottom }).workArea
  const placed = placeTrayMenu(anchor, { width, height }, workArea)
  win.setBounds(placed)
  if (!win.isVisible()) {
    shownAt = Date.now()
    win.show()
    win.focus()
  }
}

/** Open the popup anchored at the tray icon; the renderer's `tray:fit` shows it. */
export function openTrayMenu(bounds?: Rectangle): void {
  const win = ensureMenuWindow()
  menuOpen = true
  anchor = anchorFrom(bounds)
  const state = contextState()
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      if (menuOpen && !win.isDestroyed()) win.webContents.send('tray:open', state)
    })
  } else {
    win.webContents.send('tray:open', state)
  }
  clearFallback()
  // Never show the hidden window at its constructor size: without a measured
  // fit it would flash a large blank card. If a previously fitted size exists
  // and the renderer is loaded but stalled, reveal at that known size.
  showFallback = setTimeout(() => {
    showFallback = null
    if (!menuOpen || win.isDestroyed() || win.isVisible()) return
    if (win.webContents.isLoading() || lastFit === null) {
      log.warn('tray menu did not report a fit; staying hidden')
      return
    }
    log.warn('tray menu fit timed out; showing last fitted size')
    showAnchored(win, lastFit.width, lastFit.height)
  }, 800)
}

/** Renderer → main: measured popup box (shadow padding included). Positions
 *  and shows on the first fit after an open, then re-anchors in place while
 *  submenus grow the menu leftwards. */
export function fitTrayMenu(width: number, height: number): boolean {
  const win = menuWin
  if (!menuOpen || !win || win.isDestroyed()) return false
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false
  const w = Math.round(width)
  const h = Math.round(height)
  if (w <= 0 || h <= 0 || w > 1000 || h > 1000) return false
  lastFit = { width: w, height: h }
  clearFallback()
  showAnchored(win, w, h)
  return true
}

export function closeTrayMenu(): void {
  menuOpen = false
  clearFallback()
  const win = menuWin
  if (win && !win.isDestroyed() && win.isVisible()) win.hide()
}

export function trayWindowState(): TrayWindowState {
  return { open: menuOpen, ...contextState() }
}

/** Whether the tray popup is on screen — the pet's topmost watchdog must not
 *  re-raise above it while it is open. */
export function isTrayMenuOpen(): boolean {
  const win = menuWin
  return menuOpen && win !== null && !win.isDestroyed() && win.isVisible()
}

/** Pre-create the popup hidden so the first right-click is instant. */
export function warmupTrayMenu(): void {
  try {
    ensureMenuWindow()
  } catch (e) {
    log.warn(`tray menu warmup unavailable: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** Create the tray icon once; a second call is a no-op. */
export function setupTray(iconPath: string, actions: TrayActions): void {
  if (tray !== null) return
  actionsRef = actions
  try {
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) {
      log.warn(`tray icon missing: ${iconPath}`)
      return
    }
    tray = new Tray(icon)
  } catch (e) {
    log.warn(`tray unavailable: ${e instanceof Error ? e.message : String(e)}`)
    return
  }
  tray.setToolTip('Lucky Live2D')
  tray.on('right-click', (_event, bounds) => { openTrayMenu(bounds) })
  tray.on('click', () => { actions.showPet() })
}

/** Remove the icon and popup once the quit handoff has taken over. */
export function disposeTray(): void {
  closeTrayMenu()
  tray?.destroy()
  tray = null
  const win = menuWin
  menuWin = null
  if (win && !win.isDestroyed()) win.destroy()
  actionsRef = null
}
