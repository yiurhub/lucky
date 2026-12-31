/** Windows system tray: the shell owns only the icon and one popup window
 *  (`tray.html`); the menu itself is plugin-owned and opens on right-click.
 *  Its rows are registered by client plugins (`ctx.trayItems`) and host
 *  plugins (`tray.menu` RPC). Left-click runs the plugin-registered tray
 *  click action (`ctx.trayClick`, e.g. open agents) through the same tray
 *  document. The popup measures itself; the shell anchors it to the tray icon
 *  and keeps the right/bottom edge fixed while submenus expand left. */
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

export interface TrayHostState {
  /** Whether the Live2D pet window is currently on screen. */
  isPetVisible(): boolean
  /** Whether the followed session's persona resolves to an installed Live2D
   *  model — the tray's show/hide row is offered only when a window could show. */
  isPetAvailable(): boolean
}

/** Opaque fill matching the dsh menu surface (light/dark) — the frame is a
 *  native Win11 rounded frameless window, so its pixels fill the card. */
const MENU_SURFACE_LIGHT = '#fcfdfe'
const MENU_SURFACE_DARK = '#303136'
function menuBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? MENU_SURFACE_DARK : MENU_SURFACE_LIGHT
}

let tray: Tray | null = null
let hostStateRef: TrayHostState | null = null
let menuWin: BrowserWindow | null = null
let menuOpen = false
let anchor: TrayAnchor = { right: 0, bottom: 0 }
let shownAt = 0
let showFallback: NodeJS.Timeout | null = null
let lastFit: { width: number; height: number } | null = null
/** Tray-document activation handshake: a left click before the renderer's
 *  plugins mount is queued and flushed when `tray:ready` arrives. */
let trayRendererReady = false
let pendingActivation = false
let lastMenuCloseAt = 0

/** Window-level popup motion: the whole tray window slides up + fades in and
 *  slides down + fades out. Menu content has no entrance animation — it is
 *  already painted when the window shows. */
const TRAY_IN_MS = 160
const TRAY_OUT_MS = 110
const TRAY_SLIDE_PX = 6
const TRAY_ANIM_STEP_MS = 16
const CAN_ANIMATE = process.platform !== 'linux'
let animTimer: NodeJS.Timeout | null = null
let windowOpacity = 1
let menuBounds: Rectangle | null = null
let animatingOut = false
let animating = false
let animFromOpacity = 1
let animToOpacity = 1
let animFromY = 0
let animToY = 0
let animStartedAt = 0
let animDone: (() => void) | undefined

function clearFallback(): void {
  if (showFallback !== null) {
    clearTimeout(showFallback)
    showFallback = null
  }
}

function stopMenuAnim(): void {
  if (animTimer !== null) {
    clearInterval(animTimer)
    animTimer = null
  }
  animating = false
  animDone = undefined
}

function setWindowOpacity(win: BrowserWindow, value: number): void {
  windowOpacity = Math.max(0, Math.min(1, value))
  try {
    win.setOpacity(windowOpacity)
  } catch {
    windowOpacity = 1
  }
}

/** Animate the window toward an opacity + menu-bounds target. Y motion and
 *  alpha share one frame clock; interruption reads the live bounds/opacity. */
function animateMenu(
  win: BrowserWindow,
  targetOpacity: number,
  ms: number,
  onDone?: () => void,
): void {
  stopMenuAnim()
  const target = menuBounds
  if (!CAN_ANIMATE || win.isDestroyed() || target === null) {
    if (!win.isDestroyed()) {
      if (target !== null) win.setBounds(target)
      setWindowOpacity(win, targetOpacity)
    }
    onDone?.()
    return
  }
  const bounds = win.getBounds()
  animFromOpacity = windowOpacity
  animToOpacity = targetOpacity
  animFromY = bounds.y
  animToY = targetOpacity > animFromOpacity ? target.y : target.y + TRAY_SLIDE_PX
  if (animFromY === animToY && animFromOpacity === animToOpacity) {
    win.setBounds(target)
    setWindowOpacity(win, targetOpacity)
    onDone?.()
    return
  }
  animStartedAt = Date.now()
  animating = true
  animDone = onDone
  animTimer = setInterval(() => {
    if (win.isDestroyed()) {
      stopMenuAnim()
      return
    }
    const t = Math.min(1, (Date.now() - animStartedAt) / ms)
    // Ease-out on entry, ease-in on exit; interruptible at any frame.
    const eased = animToOpacity > animFromOpacity ? 1 - (1 - t) ** 3 : t * t
    const op = animFromOpacity + (animToOpacity - animFromOpacity) * eased
    const y = Math.round(animFromY + (animToY - animFromY) * eased)
    setWindowOpacity(win, op)
    const live = menuBounds
    if (live !== null) win.setBounds({ x: live.x, y, width: live.width, height: live.height })
    if (t < 1) return
    const done = animDone
    stopMenuAnim()
    setWindowOpacity(win, animToOpacity)
    if (live !== null) win.setBounds({ ...live, y: animToY })
    done?.()
  }, TRAY_ANIM_STEP_MS)
}

function contextState(): TrayContextState {
  return {
    petVisible: hostStateRef?.isPetVisible() ?? false,
    petAvailable: hostStateRef?.isPetAvailable() ?? false,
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
  win.on('hide', () => {
    stopMenuAnim()
    animatingOut = false
    menuBounds = null
    setWindowOpacity(win, 1)
  })
  win.on('closed', () => {
    nativeTheme.off('updated', syncBackground)
    if (menuWin !== win) return
    menuWin = null
    menuOpen = false
    trayRendererReady = false
    pendingActivation = false
    clearFallback()
    stopMenuAnim()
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
  menuBounds = placed
  if (!win.isVisible()) {
    shownAt = Date.now()
    stopMenuAnim()
    animatingOut = false
    // Start one slide-step lower with alpha 0; the reveal rises into place.
    win.setBounds({ ...placed, y: placed.y + TRAY_SLIDE_PX })
    setWindowOpacity(win, 0)
    win.show()
    win.focus()
    animateMenu(win, 1, TRAY_IN_MS)
    return
  }
  if (animatingOut) {
    // Reopened during the exit motion: reverse from live alpha/y into place.
    animatingOut = false
    win.focus()
    animateMenu(win, 1, TRAY_IN_MS)
    return
  }
  if (animating) {
    // Content re-measured mid-reveal (e.g. submenu): retarget in place.
    animToY = placed.y
    return
  }
  win.setBounds(placed)
  if (windowOpacity < 1) {
    win.focus()
    animateMenu(win, 1, TRAY_IN_MS)
  }
}

function sendTrayActivate(): void {
  const win = menuWin
  if (!win || win.isDestroyed()) return
  win.webContents.send('tray:activate', contextState())
}

/** Tray document mounted its plugins: flush a queued left click. */
export function trayWindowReady(): boolean {
  trayRendererReady = true
  if (pendingActivation) {
    pendingActivation = false
    sendTrayActivate()
  }
  return true
}

/** Left click on the tray icon: dispatch the plugin-registered click action
 *  (right-click is the only path that opens the menu). Clicking the icon to
 *  dismiss an open menu must not also fire the click action. */
function activateTray(): void {
  if (menuOpen || Date.now() - lastMenuCloseAt < 250) return
  if (!trayRendererReady) {
    ensureMenuWindow()
    pendingActivation = true
    return
  }
  sendTrayActivate()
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

export function closeTrayMenu(immediate = false): void {
  if (menuOpen) lastMenuCloseAt = Date.now()
  menuOpen = false
  clearFallback()
  const win = menuWin
  if (!win || win.isDestroyed() || !win.isVisible()) {
    animatingOut = false
    return
  }
  if (immediate || !CAN_ANIMATE) {
    stopMenuAnim()
    animatingOut = false
    win.hide()
    return
  }
  if (animatingOut) return
  animatingOut = true
  animateMenu(win, 0, TRAY_OUT_MS, () => {
    animatingOut = false
    if (win.isDestroyed()) return
    if (menuOpen) {
      animateMenu(win, 1, TRAY_IN_MS)
      return
    }
    win.hide()
  })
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
export function setupTray(iconPath: string, hostState: TrayHostState): void {
  if (tray !== null) return
  hostStateRef = hostState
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
  // Right-click opens the plugin-owned menu; left-click asks the tray
  // document's plugins to run their registered click action (ctx.trayClick).
  tray.on('right-click', (_event, bounds) => { openTrayMenu(bounds) })
  tray.on('click', () => { activateTray() })
}

/** Remove the icon and popup once the quit handoff has taken over. */
export function disposeTray(): void {
  closeTrayMenu(true)
  stopMenuAnim()
  tray?.destroy()
  tray = null
  const win = menuWin
  menuWin = null
  if (win && !win.isDestroyed()) win.destroy()
  trayRendererReady = false
  pendingActivation = false
  hostStateRef = null
}
