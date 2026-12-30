// Transient flyout windows — one shared menu-panel spec for every pet flyout
// (personas, TTS, models): same card width, max height, inset, motion and
// placement. Each flyout lives in its own frameless transparent OS window so
// the pet's 280x360 rect never clips it. The renderer reports its measured
// panel box; main reveals the window at that exact size, centered on the pet
// window and clamped to the display work area. Only one flyout exists at a
// time; dismissed on blur, Escape, or selection.
import { BrowserWindow, ipcMain, screen } from 'electron'
import { errorMessage } from '@lucky/util-core/errors.js'
import { findPreloadScript } from './window-registry.js'
import { appUrl } from './web-document.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('flyout')

/** Unified creation box; the renderer's measured fit replaces it before reveal. */
const FLYOUT_INITIAL_SIZE = { width: 260, height: 180 } as const
/** Hard cap for renderer-reported dimensions (the CSS already clamps). */
const FLYOUT_MAX_SIZE = { width: 420, height: 600 } as const
/** Reveal at the initial box if a stalled renderer never reports its fit. */
const FLYOUT_SHOW_FALLBACK_MS = 800

interface FlyoutFit {
  readonly width: number
  readonly height: number
}

interface FlyoutSession {
  readonly win: BrowserWindow
  readonly pet: BrowserWindow
  readonly kind: string
  ready: boolean
  shown: boolean
  fit: FlyoutFit | undefined
  fallback: NodeJS.Timeout | null
}

let session: FlyoutSession | null = null

function clearFallback(current: FlyoutSession): void {
  if (current.fallback === null) return
  clearTimeout(current.fallback)
  current.fallback = null
}

function closeFlyout(): void {
  const current = session
  session = null
  if (current === null) return
  clearFallback(current)
  if (!current.win.isDestroyed()) current.win.close()
}

/** Whether a flyout is on screen — the pet's z-order watchdog must not bury it. */
export function isFlyoutOpen(): boolean {
  return session !== null && !session.win.isDestroyed()
}

interface OpenOpts {
  kind: string
}

export function registerFlyoutIpc(getPetWindow: () => BrowserWindow | null): void {
  // Every flyout shares one placement: centered on the pet window on both
  // axes, clamped so a flyout near a screen edge stays inside the work area.
  function placeFlyout(win: BrowserWindow, pet: BrowserWindow): void {
    const [w, h] = win.getSize()
    const [px, py] = pet.getPosition()
    const [pw, ph] = pet.getSize()
    const { workArea } = screen.getDisplayMatching(pet.getBounds())
    const maxX = Math.max(workArea.x, workArea.x + workArea.width - w)
    const maxY = Math.max(workArea.y, workArea.y + workArea.height - h)
    const fx = Math.round(Math.min(Math.max(px + pw / 2 - w / 2, workArea.x), maxX))
    const fy = Math.round(Math.min(Math.max(py + ph / 2 - h / 2, workArea.y), maxY))
    win.setPosition(fx, fy)
  }

  function reveal(current: FlyoutSession): void {
    if (current.shown || !current.ready || current.fit === undefined) return
    if (current.win.isDestroyed() || current.pet.isDestroyed()) return
    current.shown = true
    clearFallback(current)
    current.win.setSize(current.fit.width, current.fit.height)
    placeFlyout(current.win, current.pet)
    current.win.show()
    current.win.focus()
    // Dismiss when focus leaves the flyout. Attached after a short delay so the
    // initial focus handshake does not trip an instant close; the pet and the
    // flyout are both always-on-top, so ignore a blur during the settle window.
    const shownAt = Date.now()
    setTimeout(() => {
      if (current.win.isDestroyed()) return
      current.win.on('blur', () => {
        if (Date.now() - shownAt < 400) return
        if (session === current) closeFlyout()
      })
    }, 150)
  }

  const open = (opts: OpenOpts, pet: BrowserWindow | null): boolean => {
    if (!pet) return false
    closeFlyout() // one flyout at a time

    const win = new BrowserWindow({
      width: FLYOUT_INITIAL_SIZE.width,
      height: FLYOUT_INITIAL_SIZE.height,
      transparent: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      // Only the renderer's 160ms flyout-enter motion animates; Windows'
      // native hidden→shown fade would otherwise play on top of it.
      thickFrame: false,
      show: false,
      focusable: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        preload: findPreloadScript(),
      },
    })
    placeFlyout(win, pet)

    const current: FlyoutSession = {
      win,
      pet,
      kind: opts.kind,
      ready: false,
      shown: false,
      fit: undefined,
      fallback: null,
    }
    session = current
    void win.loadURL(appUrl({ window: 'flyout', kind: opts.kind }))

    win.once('ready-to-show', () => {
      current.ready = true
      reveal(current)
    })
    win.on('closed', () => {
      clearFallback(current)
      if (session === current) session = null
      if (!pet.isDestroyed()) pet.webContents.send('flyout:closed', { kind: current.kind })
    })

    // Never show at the unmeasured initial box unless the renderer stalls: the
    // first fit from the renderer reveals the window at its real menu size.
    current.fallback = setTimeout(() => {
      current.fallback = null
      if (current.shown || win.isDestroyed()) return
      if (!current.ready || win.webContents.isLoading()) {
        log.warn(`flyout ${opts.kind} did not report a fit; staying hidden`)
        return
      }
      log.warn(`flyout ${opts.kind} fit timed out; showing the initial size`)
      current.fit ??= { ...FLYOUT_INITIAL_SIZE }
      reveal(current)
    }, FLYOUT_SHOW_FALLBACK_MS)

    return true
  }

  ipcMain.handle('flyout:open', (e, opts: unknown) => {
    try {
      if (!opts || typeof opts !== 'object' || typeof (opts as OpenOpts).kind !== 'string') {
        throw new Error('flyout:open requires { kind }')
      }
      // Anchor to the window that opened the flyout (the pet window), falling
      // back to the main pet window when the sender cannot be resolved.
      const senderWin = BrowserWindow.fromWebContents(e.sender)
      const pet = senderWin && !senderWin.isDestroyed() ? senderWin : getPetWindow()
      return open(opts as OpenOpts, pet)
    } catch (err) {
      log.error(`IPC flyout:open -> throw: ${errorMessage(err)}`)
      throw err
    }
  })

  ipcMain.handle('flyout:close', () => {
    closeFlyout()
    return true
  })

  // The flyout measures its own panel and reports the border-box; the first
  // fit reveals the window at that size, later fits re-center after content
  // changes (loading skeleton -> loaded list). Only the current flyout's
  // renderer may resize it.
  ipcMain.handle('flyout:resize', (e, w: unknown, h: unknown) => {
    const current = session
    if (current === null || current.win.isDestroyed() || current.win.webContents !== e.sender) return true
    if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h)) return true
    if (w <= 0 || h <= 0) return true
    const width = Math.min(Math.round(w), FLYOUT_MAX_SIZE.width)
    const height = Math.min(Math.round(h), FLYOUT_MAX_SIZE.height)
    if (current.fit !== undefined && current.fit.width === width && current.fit.height === height) return true
    current.fit = { width, height }
    current.win.setSize(width, height)
    if (!current.pet.isDestroyed()) placeFlyout(current.win, current.pet)
    reveal(current)
    return true
  })
}
