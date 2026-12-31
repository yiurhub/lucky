import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, powerMonitor, protocol, screen, Menu, globalShortcut, session, shell, type Rectangle } from 'electron'
import { WINDOW_LIMITS } from '@lucky/contracts/app-config.js'
import { getApiPort } from '@lucky/settings/store.js'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import type {
  ShellSettings,
} from '@lucky/contracts/types.js'
import type { ClientPluginManifest } from '@lucky/contracts/client-plugins.js'
import { WINDOW_DEFAULTS, WINDOW_PRESETS, ICON_PATH } from './window-options.js'
import { loadSettings, saveSettings, SettingsPatchSchema } from './settings.js'
import { APP_SCHEME_PRIVILEGES, appUrl, ownsDocument, registerAppProtocol, setRemoteBaseUrl } from './web-document.js'
import { startLocalLive2d, stopLocalLive2d } from './local-live2d-server.js'
import { setAlwaysOnTop, setIgnoreMouseEvents, close, resizeToFit, moveToClamped, keepTopmost, parkWindowOffscreen } from './window-control.js'
import {
  registerWindow,
  openWindow,
  buildStandardWindow,
  findPreloadScript,
  getWindow,
  markAppQuitting,
  isAppQuitting,
  warmupWindow,
  registerDynamicPreset,
  syncWindowBackgrounds,
} from './window-registry.js'
import { registerFlyoutIpc, isFlyoutOpen } from './flyout.js'
import { setupTray, disposeTray, fitTrayMenu, closeTrayMenu, trayWindowState, trayWindowReady, warmupTrayMenu, isTrayMenuOpen } from './tray.js'
import { registerAskIpc } from './ask.js'
import { registerApprovalIpc } from './approval.js'
import { registerDshOpenSession, setupAgentsWindow } from './agents-dsh.js'
import { startBundledBackend, stopBundledBackend, backendHost, onAgentHostState } from './backend.js'
import { DesktopQuitConfirmation } from './quit-confirmation.js'
import { isInstallerOwnsQuit, isSessionEnding, markSessionEnding } from './quit-state.js'
import {
  autoUpdateAvailable,
  checkForUpdates,
  downloadUpdate,
  getUpdateChannel,
  getUpdateState,
  installUpdate,
  refreshAgentUpdate,
  setUpdateChannel,
  startAutoUpdate,
} from './update.js'
import {
  startVoice,
  feedVoice,
  stopVoice,
  listVoiceModels,
  downloadVoiceModel,
  removeVoiceModel,
  cancelVoiceDownload,
  pauseVoiceDownload,
} from './stt.js'
import { scope } from './log.js'
import { setDesktopLocale } from './locale.js'
import { apiFetch, apiRpc } from './api-fetch.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('main')
import { errorMessage } from '@lucky/util-core/errors.js'

// Register the app scheme as privileged BEFORE app is ready 鈥?it is the origin
// every window's document comes from.
//
// `dsh-resource` is dsh's resource-address scheme (`dsh-resource://file/鈥,
// the protocol key is the URL host). This Electron's Chromium parses a
// non-standard scheme's authority with an empty host 鈥?the dsh client then
// reports every file resource as unavailable 鈥?so the scheme must be
// registered as standard. Nothing is served through it; the privilege only
// fixes the parse, the same way dsh desktop's own app scheme is declared.
protocol.registerSchemesAsPrivileged([
  APP_SCHEME_PRIVILEGES,
  { scheme: 'dsh-resource', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

// Chromium's default Windows ANGLE backend (D3D11 + DirectComposition) still
// flashes/stales during resize on discrete-GPU Windows 11 (DWM MPO present
// path). `--disable-direct-composition` avoids it but breaks GPU channel init
// here (CreateCommandBuffer transient failure + software fallback). Use the
// GPU-accelerated ANGLE Vulkan backend instead, which Electron's resize
// investigation lists as artifact-free; LUCKY_ANGLE overrides the backend.
ensureUtf8Console()

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('use-angle', process.env.LUCKY_ANGLE || 'vulkan')
} else if (process.env.LUCKY_ANGLE !== undefined && process.env.LUCKY_ANGLE !== '') {
  app.commandLine.appendSwitch('use-angle', process.env.LUCKY_ANGLE)
}

// App identity for the Windows taskbar / Task Manager 鈥?without this the
// running app shows as "Electron". Safe to call before ready; does not
// touch the userData path (unlike app.setName).
app.setAppUserModelId('Lucky Live2D')


// Read once at startup; the renderer queries this through `system:info`.
// `app.getAppPath()` is the canonical root (works in both dev and the bundled `out/` build).
const PKG = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf-8')) as {
  version: string
  name: string
}

/** Whether an origin points back at this machine. "Bundled backend" is exactly
 *  this test, so a loopback `baseUrl` keeps the local lifecycle; anything else
 *  is a remote origin. A hostname other than `localhost` is treated as remote —
 *  a deployment that fronts the backend with a LAN name is not this shell's to
 *  spawn. */
function isLoopback(origin: string): boolean {
  let host: string
  try {
    host = new URL(origin).hostname
  } catch {
    return true
  }
  const bare = host.replace(/^\[|\]$/gu, '')
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1' || bare === '0.0.0.0'
}

let mainWindow: BrowserWindow | null = null
/** Auto-update loop, armed only in a packaged run. */
let stopAutoUpdate: (() => void) | null = null
let settings: ShellSettings = loadSettings()
/** The one backend origin this shell talks to. A configured `baseUrl` (the
 *  user's own edit in the console) wins; otherwise it is the
 *  bundled backend on the port the settings store names 鈥?the same read the
 *  backend itself obeys, so a changed `config.api.port` cannot leave the shell
 *  probing a port nobody binds, starting a second backend and then reaching
 *  neither. Resolved once here: no other module keeps a copy to disagree. */
/** Split a configured remote address into the clean backend origin and the
 *  `?token=` sign-in URL when the user pasted the URL `lucky web` printed. */
function splitRemoteBase(raw: string): { base: string; tokenUrl: string | null } {
  try {
    const url = new URL(raw)
    const tokenUrl = url.searchParams.has('token') ? url.href : null
    url.searchParams.delete('token')
    const clean = `${url.origin}${url.pathname === '/' ? '' : url.pathname.replace(/\/+$/u, '')}`
    return { base: clean, tokenUrl }
  } catch {
    return { base: raw.replace(/\/+$/u, ''), tokenUrl: null }
  }
}
const { base: BASE_URL, tokenUrl: REMOTE_TOKEN_URL } = splitRemoteBase(
  settings.baseUrl ?? `http://127.0.0.1:${getApiPort()}`,
)
/** A `baseUrl` that is not this machine means a remote origin: the shell loads
 *  that origin's web application and never spawns a local backend. Loopback in
 *  any spelling stays "bundled". */
const REMOTE_ORIGIN = isLoopback(BASE_URL) ? null : BASE_URL
if (REMOTE_ORIGIN !== null) setRemoteBaseUrl(REMOTE_ORIGIN)
// The preload hands this to the renderer (sandbox is off), which is how the
// client learns the origin without an IPC round trip on the first-paint path.
process.env.LUCKY_BASE_URL = BASE_URL
/** Loopback origin for the Live2D model tree, or null when this install keeps
 *  streaming the bytes from the backend. Started inside `whenReady` (it needs
 *  no Electron API, but a failed listen must not hold up the first window) and
 *  read twice: by the CSP below and by the preload, through the environment. */
let localLive2dBase: string | null = null
// Per-window drag target keyed by BrowserWindow.id 鈥?frozen at drag start
// (position + size) so we never read getSize() back during moves. Reading
// it back on every mousemove is what feeds the Windows DPI rounding drift
// loop (see moveToClamped); a transparent frameless window creeps larger
// without the size freeze.
const dragState = new Map<number, { x: number; y: number; w: number; h: number }>()

// DevTools shortcut 鈥?installed on EVERY webContents from
// `web-contents-created`. Frameless / no-app-menu setups (and windows where a
// modal has eaten focus) don't route Chromium's built-in Ctrl+Shift+I / F12 to
// the focused webContents, so we hook before-input-event directly. Per-window
// installation is not enough: the agents window's dsh app is a child
// WebContentsView, which owns the keyboard focus while the window's own
// webContents never sees the key.
function hookDevtoolsShortcut(wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    const isToggle = (input.key.toLowerCase() === 'i' && input.control && input.shift) || input.key === 'F12'
    if (isToggle) {
      if (input.type === 'keyDown') wc.toggleDevTools()
      event.preventDefault()
    }
  })
}

// Fullscreen click-through overlay above the pet 鈥?chat bubbles live in
// their own OS window so a long reply can span the full screen width
// without being clipped by the pet's small rect. Display-only, never steals focus.
let bubbleOverlayWin: BrowserWindow | null = null
// Head anchor in PET-WINDOW client coords, reported by the renderer. Held
// here so we can re-translate to screen coords on move/resize without
// round-tripping back to the renderer each time.
let lastHeadClient: { x: number; y: number } | null = null

/** A fullscreen transparent overlay only needs to be on screen while it has
 *  something to paint. Keeps one hidden until content arrives and hides it
 *  again the moment the overlay reports its stack empty, so an idle overlay
 *  stops costing DWM compositing time. */
function makeOverlayVisibility(getWin: () => BrowserWindow | null): {
  show(): void
  hide(): void
} {
  const win = (): BrowserWindow | null => {
    const w = getWin()
    return w && !w.isDestroyed() ? w : null
  }
  return {
    show(): void {
      const w = win()
      if (w && !w.isVisible()) {
        w.showInactive()
        // Re-layer into the DWM z-order 鈥?a transparent click-through
        // window shown via showInactive can sit un-composited until an
        // explicit moveTop() nudges Windows to paint it.
        w.moveTop()
      }
    },
    hide(): void {
      const w = win()
      if (w && w.isVisible()) w.hide()
    },
  }
}

const bubbleVis = makeOverlayVisibility(() => bubbleOverlayWin)

// The pet is a layered transparent window with no taskbar entry. Windows can
// stop presenting it while it still reports visible (DWM idling, Win+D, a GPU
// reset) and nothing else would ever bring it back. A slow tick re-asserts it,
// skipping every surface that owns the topmost band for itself.
const PET_REASSERT_MS = 10_000
let petTimer: NodeJS.Timeout | null = null

/** A transient surface owns the topmost band while it is on screen 鈥?the pet
 *  must not re-raise above its own flyout/dialog and bury it. */
function surfaceOwnsTopmost(): boolean {
  return !!getWindow('ask')?.isVisible() || !!getWindow('approval')?.isVisible() || isFlyoutOpen() || isTrayMenuOpen()
}

function reassertPet(): void {
  const w = mainWindow
  if (!w || w.isDestroyed() || isAppQuitting() || !petShouldShow()) return
  if (!w.isVisible()) {
    presentPet(w, true)
    log.info('pet window was hidden 鈥?re-shown')
    return
  }
  if (surfaceOwnsTopmost()) {
    w.webContents.invalidate()
    return
  }
  if (settings.alwaysOnTop) {
    keepTopmost(w)
    // The bubble overlay shares the topmost bucket; re-raise it so open
    // bubbles stay above the pet.
    const overlay = bubbleOverlayWin
    if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.moveTop()
  } else {
    w.webContents.invalidate()
  }
}

function startPetWatchdog(): void {
  if (petTimer) return
  petTimer = setInterval(reassertPet, PET_REASSERT_MS)
}

function stopPetWatchdog(): void {
  if (!petTimer) return
  clearInterval(petTimer)
  petTimer = null
}

function createWindow(): void {
  petReady = false
  petParked = false
  petBounds = null
  petModelAvailable = null
  const preloadPath = findPreloadScript()
  log.info(`createWindow: begin, preload=${preloadPath}`)
  const display = screen.getPrimaryDisplay()
  const { width: sw, height: sh } = display.workAreaSize
  const x = Math.max(0, sw - WINDOW_DEFAULTS.width - WINDOW_LIMITS.edgeOffset)
  const y = Math.max(0, sh - WINDOW_DEFAULTS.height - WINDOW_LIMITS.edgeOffset)

  // Diagnostic mode: LUCKY_FORCE_OPAQUE=1 renders the pet as a plain
  // opaque rectangle, so "renderer paints nothing" and "transparent
  // compositing failed on this machine" can be told apart with one env var.
  const forceOpaque = process.env.LUCKY_FORCE_OPAQUE === '1'
  mainWindow = new BrowserWindow({
    ...WINDOW_DEFAULTS,
    ...(forceOpaque ? { transparent: false, skipTaskbar: false, backgroundColor: '#101418' } : {}),
    title: 'Lucky Live2D',
    x,
    y,
    webPreferences: {
      ...WINDOW_DEFAULTS.webPreferences,
      preload: preloadPath,
    },
  })

  if (petHiddenByUser) mainWindow.webContents.setBackgroundThrottling(true)
  void mainWindow.loadURL(appUrl({}))
  log.info(`renderer: ${appUrl({})}`)
  // A failed renderer load never reaches ready-to-show, so the window stays
  // hidden with zero signal 鈥?this listener is the only trace it happened.
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, description, url) => {
    if (errorCode === -3) return // ABORTED 鈥?routine navigation cancel
    log.warn(`renderer load failed (${errorCode}): ${description} ${url}`)
  })
  mainWindow.webContents.on('did-finish-load', () => { log.info('did-finish-load') })
  // Preload parse/throw 鈥?the exact failure class that silently kills the
  // first paint. Without this hook it only surfaces as a missing show().
  mainWindow.webContents.on('preload-error', (_e, path, err) => {
    log.warn(`preload failed: ${path} ${err}`)
  })
  // The one death that dodges both did-fail-load and ready-to-show: the
  // renderer (or GPU helper) crashing before the first paint.
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (isAppQuitting()) return
    log.warn(`render-process-gone: ${details.reason} exitCode=${details.exitCode}`)
  })
  mainWindow.on('ready-to-show', () => {
    petReady = true
    // Reveal only when the session's persona resolves to a model and the user
    // has not hidden the window. A hidden start parks off-screen (Windows) or
    // stays hidden; the later reveal is an instant move, not a show transition.
    applyPetVisibility()
    if (petShouldShow()) {
      // visible=true + sane bounds while the user sees nothing = the window
      // IS on screen but paints nothing (transparent/empty) — the split
      // between "never shown" and "shown but physically invisible".
      log.info(
        `[boot] pet window shown, visible=${mainWindow?.isVisible()}, bounds=${JSON.stringify(mainWindow?.getBounds())}`,
      )
    } else {
      const reason = petModelAvailable === false
        ? 'no live2d model for the bound persona'
        : petHiddenByUser ? 'tray preference' : 'waiting for persona model'
      log.info(`[boot] pet window starts hidden (${reason})`)
    }
  })

  // Pipe renderer console output into the main process log so we can see
  // it in the terminal (no DevTools needed).
  mainWindow.webContents.on('console-message', (details) => {
    const tag = details.level === 'error' ? 'error'
      : details.level === 'warning' ? 'warn'
        : details.level === 'debug' ? 'verbose' : 'info'
    log[tag === 'error' ? 'error' : tag === 'warn' ? 'warn' : 'info'](
      `[renderer ${tag}] ${details.message} (${details.sourceId}:${String(details.lineNumber)})`,
    )
  })

  // Suppress Electron's default context menu. The renderer's React
  // onContextMenu opens the custom action panel 鈥?without this the OS
  // shows a generic black menu on top of it.
  mainWindow.webContents.on('context-menu', (e) => {
    e.preventDefault()
  })
  mainWindow.on('closed', () => {
    stopPetWatchdog()
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) bubbleOverlayWin.destroy()
    bubbleOverlayWin = null
    mainWindow = null
    // Closing the pet exits the app. hideOnClose secondary windows (console,
    // agents) stay alive hidden, which would stop window-all-closed from
    // firing 鈥?quit explicitly so before-quit marks quitting and the hidden
    // windows get destroyed instead of re-hidden, letting the process exit.
    if (process.platform !== 'darwin') app.quit()
  })

  // Window sizing is renderer-driven via window:resizeToFit 鈥?the bubble
  // stack can grow up without being clipped at the top of the pet window.
  // Renderer chooses width = WINDOW_DEFAULTS.width (desktop-pet look) and
  // height = max(WINDOW_DEFAULTS.height, bubble + model + input).

  setAlwaysOnTop(mainWindow, settings.alwaysOnTop)

  // An always-on-top transparent window can be demoted by Windows when a
  // native menu or another floating window takes the foreground (the
  // occasional right-click loss). Re-assert the bit whenever the pet loses
  // focus or is shown again, so it comes back without a taskbar click.
  const pet = mainWindow
  pet.on('blur', () => {
    petFocusRestorePending = true
    if (!settings.alwaysOnTop) return
    setTimeout(() => {
      // Opening the pet's own flyout/dialog blurs the pet by design; raising
      // it back would put the pet over the very surface the user just opened
      // (the flyout then looks invisible and cannot be clicked).
      if (pet.isDestroyed() || !isPetVisible() || pet.isFocused() || surfaceOwnsTopmost()) return
      petFocusRestorePending = false
      keepTopmost(pet)
    }, 50)
  })
  // The flyout closes on blur; clicking the pet afterwards gives it focus,
  // which is the natural moment to restore its band without waiting for the
  // watchdog tick. A focus gained by merely revealing the window does not
  // re-compose it again (that replays the reveal animation).
  pet.on('focus', () => {
    const restore = petFocusRestorePending
    petFocusRestorePending = false
    if (restore && settings.alwaysOnTop && !surfaceOwnsTopmost()) keepTopmost(pet)
  })

  // Whenever the pet window moves or resizes, the head's screen position
  // changes 鈥?re-translate the held client anchor and push the new screen
  // anchor to the bubble overlay so the stack follows the character.
  mainWindow.on('move', () => {
    sendBubbleAnchor()
  })
  mainWindow.on('resize', () => {
    sendBubbleAnchor()
  })

  startCursorTracker()
}

// Last bubble snapshot the pet pushed 鈥?held so a replay can fire when the
// overlay finishes loading (it may mount after the first reply already streamed in).



// Global cursor tracker 鈥?the pet follows the cursor anywhere on the virtual
// desktop, not just inside its own window, so there is no "left the window →
// reset gaze" path: the cursor is always somewhere on screen. Electron main
// has no global mouse-move event, so we poll screen.getCursorScreenPoint() on
// a timer and forward changed positions to every live pet window, each tagged
// with that window's own screen origin so the renderer can map the global
// point into canvas-local coords. Auto-stops once no pet window remains.
let cursorTimer: NodeJS.Timeout | null = null
let lastCursorX = Number.NaN
let lastCursorY = Number.NaN
const CURSOR_POLL_MS = 33 // ~30Hz; the model's focus controller lerps, so this stays smooth without busy-polling.

/** The windows that carry a stage 鈥?the pet's, and only the pet's. */
function livePetWindows(): BrowserWindow[] {
  const w = mainWindow
  return w !== null && isPetVisible() ? [w] : []
}


function startCursorTracker(): void {
  if (cursorTimer) return
  const tick = (): void => {
    const wins = livePetWindows()
    if (wins.length === 0) {
      stopCursorTracker()
      return
    }
    const p = screen.getCursorScreenPoint()
    // Dedup: skip the IPC unless the cursor actually moved. Keeps the renderer
    // idle (and the rAF coalesced to one focus() per frame) while the mouse
    // is still.
    if (p.x === lastCursorX && p.y === lastCursorY) return
    lastCursorX = p.x
    lastCursorY = p.y
    for (const w of wins) {
      try {
        const [wx, wy] = w.getPosition()
        w.webContents.send('cursor:screen', { cx: p.x, cy: p.y, wx, wy })
      } catch {
        /* window tearing down between poll and send */
      }
    }
  }
  cursorTimer = setInterval(tick, CURSOR_POLL_MS)
}

function stopCursorTracker(): void {
  if (!cursorTimer) return
  clearInterval(cursorTimer)
  cursorTimer = null
}

// Create the fullscreen, transparent, click-through overlay that paints chat
// bubbles above the pet's head. Idempotent 鈥?lives the whole app lifetime,
// fully transparent until the pet pushes messages.
function createBubbleOverlay(): void {
  if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) return
  const b = screen.getPrimaryDisplay().bounds
  bubbleOverlayWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    transparent: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    focusable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // The overlay sits above the pet and covers the screen; Chromium's
      // occlusion tracker would otherwise flag the PET as occluded and
      // throttle its rAF loop to ~1Hz, which is the pipeline that pushes
      // bubble updates 鈥?perceived as sluggish bubble streaming.
      backgroundThrottling: false,
      preload: findPreloadScript(),
    },
  })
  // Display-only click-through: events pass straight through to windows
  // beneath WITHOUT being routed through this renderer. `forward: true` would
  // make the OS forward every mouse-move across the whole screen into this
  // process (continuous IPC + hit-test work) for nothing 鈥?the bubble
  // surface has no mouse handlers, so there is nothing to receive them.
  bubbleOverlayWin.setIgnoreMouseEvents(true, { forward: false })
  // Pipe the overlay renderer's console into the main log. This window has
  // no DevTools shortcut, so without this a render error or a missed IPC
  // event here is completely invisible 鈥?which is why "bubbles don't show"
  // had no clue in the terminal.
  bubbleOverlayWin.webContents.on('console-message', (details) => {
    const tag = details.level === 'error' ? 'error'
      : details.level === 'warning' ? 'warn'
        : details.level === 'debug' ? 'verbose' : 'info'
    log[tag === 'error' ? 'error' : tag === 'warn' ? 'warn' : 'info'](
      `[bubble ${tag}] ${details.message} (${details.sourceId}:${String(details.lineNumber)})`,
    )
  })
  void bubbleOverlayWin.loadURL(appUrl({ window: 'bubbles' }))
  // The renderer subscribes to `bubble:anchor` in its first effect; give it a
  // beat after load, then push the anchor main held from before this window
  // existed (the pet reports its head long before the first bubble).
  bubbleOverlayWin.webContents.on('did-finish-load', () => {
    setTimeout(sendBubbleAnchor, 250)
  })
  log.info(`bubble overlay: ${appUrl({ window: 'bubbles' })}`)
  bubbleOverlayWin.on('closed', () => {
    if (bubbleOverlayWin === null) return
    bubbleOverlayWin = null
  })
  // Window stays hidden on load; bubbleVis shows it when the pet pushes
  // non-empty messages and the overlay reports back (bubble:empty) once its
  // stack has been destroyed, so an idle overlay stops costing DWM
  // compositing time.
}

// Translate the pet's held client head-anchor into the overlay window's
// client coords and push it. Called on pet move/resize and on fresh anchor.
// The renderer applies `.bubble-stack { transform: translateX(-50%) }` to
// centre each bubble on the head.
function sendBubbleAnchor(): void {
  if (!bubbleOverlayWin || bubbleOverlayWin.isDestroyed()) return
  if (!mainWindow || mainWindow.isDestroyed()) return
  const [px, py] = mainWindow.getPosition()
  const [ox, oy] = bubbleOverlayWin.getPosition()
  const [pw] = mainWindow.getSize()
  // Before the model reports its head, park the stack over the pet window's
  // top centre 鈥?never the overlay's default screen centre.
  const anchor = lastHeadClient ?? { x: pw / 2, y: 24 }
  bubbleOverlayWin.webContents.send('bubble:anchor', {
    x: px + anchor.x - ox,
    y: py + anchor.y - oy,
  })
}

// Re-bind a different sessionId to the pet window 鈥?settings follow, and the
// renderer re-reads the persona triple off the broadcast below.
function rebindSession(next: ShellSettings): void {
  settings = next
  saveSettings(settings)
  // The window's own state, not a file observation: the WebSocket carries
  // persona and config writes, but nothing announces "this window now follows
  // another session". Every window hears it 鈥?the session id is global, and
  // the console's session-keyed reads (effort, memory) follow it.
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    w.webContents.send('settings:updated', settings)
    if (w === mainWindow) w.webContents.send('session:switched', { sessionId: next.sessionId })
  }
}

/** Restore this desktop's remembered session as the backend's active one.
 *  Bind is the one move that sets the pointer, and it runs at boot and after
 *  every supervised respawn. A remembered id deleted from another surface
 *  revives to the most recently used row, and that choice is written back. */
async function restoreRememberedSession(): Promise<void> {
  if (!settings.sessionId) return
  const bind = async (id: string): Promise<boolean> => {
    try {
      await apiRpc(BASE_URL, 'sessions.bind', { id })
      return true
    } catch (e) {
      log.warn(`restoring session ${id}: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  }
  // A spawned backend binds only once its agent host is ready (the state is
  // pushed over IPC); an adopted/external backend has no channel and is bound
  // once directly. No timed retry loop: readiness is the only edge we wait on.
  if (backendHost() !== undefined) {
    const ready = await new Promise<boolean>((resolve) => {
      let settled = false
      const sub: { off?: () => void } = {}
      const finish = (value: boolean): void => {
        if (settled) return
        settled = true
        sub.off?.()
        clearTimeout(deadline)
        resolve(value)
      }
      const deadline = setTimeout(() => { finish(false) }, 20_000)
      deadline.unref()
      sub.off = onAgentHostState((state) => {
        if (state?.ready === true) finish(true)
      })
    })
    if (!ready) {
      log.warn('restoring session: agent host did not become ready in time')
      return
    }
  }
  if (await bind(settings.sessionId)) return
  const stale = settings.sessionId
  try {
    const body = await apiRpc<{ data?: Array<{ id?: unknown; updatedAt?: unknown }> }>(BASE_URL, 'sessions.list').catch(() => null)
    const rows = (body?.data ?? []).filter(
      (row): row is { id: string; updatedAt?: number } => typeof row.id === 'string' && row.id !== '',
    )
    // The most recently used row is the better revival target; the list's own
    // order is not recency.
    const first = rows.reduce<{ id: string; updatedAt?: number } | undefined>(
      (best, row) => (best === undefined || (row.updatedAt ?? 0) > (best.updatedAt ?? 0) ? row : best),
      undefined,
    )?.id
    if (first && await bind(first)) {
      settings = { ...settings, sessionId: first }
      saveSettings(settings)
      log.info(`revived stale session ${stale} -> ${first}`)
    }
  } catch (e) {
    log.warn(`session fallback failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** Set by an explicit hide action so the pet topmost watchdog does not re-show
 *  a window the user chose to hide. */
let petHiddenByUser = settings.petHidden === true
/** Whether the followed session's persona binds (or id-matches) an installed
 *  Live2D model. Reported by the pet document; null until it knows, and the
 *  window stays hidden until a model is confirmed. */
let petModelAvailable: boolean | null = null
/** True once the pet window finished its first paint — reveals wait for it. */
let petReady = false
/** Set when the pet loses focus without an immediate topmost restore (another
 *  surface owns the band); the next focus restores it once. */
let petFocusRestorePending = false
/** Screen bounds saved while the pet is parked off-screen. */
let petBounds: Rectangle | null = null
/** True while the hidden pet window stays shown at the off-screen park spot. */
let petParked = false

function persistPetHidden(hidden: boolean): void {
  if (settings.petHidden === hidden) return
  settings = { ...settings, petHidden: hidden }
  saveSettings(settings)
}

/** Tell the pet renderer whether it is on screen. A parked window stays shown
 *  to Chromium (no visibilitychange), so the renderer pauses its Live2D
 *  ticker from this signal instead of relying on background throttling. */
function sendPetVisibility(w: BrowserWindow, visible: boolean): void {
  if (!w.isDestroyed()) w.webContents.send('pet:visibility', visible)
}

/** Hide the pet without a hidden→shown transition: on Windows the transparent
 *  window stays shown and parks off-screen because every show() replays the
 *  native DWM reveal; other platforms hide normally. */
function parkPet(w: BrowserWindow): void {
  if (process.platform !== 'win32') {
    if (w.isVisible()) w.hide()
    return
  }
  if (petParked) return
  petBounds = parkWindowOffscreen(w)
  w.setSkipTaskbar(true)
  petParked = true
  sendPetVisibility(w, false)
}

/** Move a parked pet back onto the desktop without calling show(). */
function unparkPet(w: BrowserWindow): void {
  if (!petParked) return
  petParked = false
  if (petBounds) w.setBounds(petBounds)
  w.setSkipTaskbar(settings.alwaysOnTop)
  sendPetVisibility(w, true)
}

/** Reveal (or restore) the pet window and schedule one paint frame.
 *  Avoids moveTop()/recompose() here: Electron's moveTop is
 *  SetWindowPos(HWND_TOP, SWP_SHOWWINDOW) on Windows, which replays the
 *  native show transition right after show() and produced the double pop.
 *  setAlwaysOnTop() still re-asserts the band without that flag. */
function presentPet(w: BrowserWindow, inactive = false): void {
  if (w.isMinimized()) w.restore()
  if (!w.isVisible()) {
    if (inactive) w.showInactive()
    else w.show()
  }
  if (settings.alwaysOnTop) w.setAlwaysOnTop(true)
  // A reveal that skipped the parked path (model reported before ready-to-show)
  // must still unpause the stage ticker — the renderer starts paused off-screen.
  sendPetVisibility(w, true)
  w.webContents.invalidate()
}

/** Effective visibility: the followed persona has a model and the user has
 *  not hidden the window. */
function petShouldShow(): boolean {
  return petModelAvailable === true && !petHiddenByUser
}

/** Apply the effective pet visibility to the OS window — the one place the
 *  window is parked or revealed, whichever input (user toggle or model
 *  availability) changed the desired state. A hidden window runs throttled
 *  (no rAF/GPU work) with cursor/topmost polling stopped; on Windows it parks
 *  off-screen instead of hide() so revealing never replays the DWM transition. */
function applyPetVisibility(): void {
  const w = mainWindow
  if (!w || w.isDestroyed() || !petReady) return
  if (!petShouldShow()) {
    stopPetWatchdog()
    stopCursorTracker()
    w.webContents.setBackgroundThrottling(true)
    const overlay = bubbleOverlayWin
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.setBackgroundThrottling(true)
      if (overlay.isVisible()) overlay.hide()
    }
    parkPet(w)
    return
  }
  petFocusRestorePending = false
  // Hidden pet windows run under default background throttling (rAF paused,
  // timers throttled — no CPU/GPU burn while hidden); resume the live pipeline
  // before revealing so the bubble stream stays unthrottled like before.
  w.webContents.setBackgroundThrottling(false)
  const overlay = bubbleOverlayWin
  if (overlay && !overlay.isDestroyed()) overlay.webContents.setBackgroundThrottling(false)
  unparkPet(w)
  presentPet(w)
  startPetWatchdog()
  startCursorTracker()
}

/** The pet document's report: does the followed session's persona bind (or
 *  id-match) an installed Live2D model? Until it reports true the window stays
 *  hidden; an explicit user hide still wins once it does. */
function reportPetModelAvailable(available: boolean): void {
  if (petModelAvailable === available) return
  petModelAvailable = available
  log.info(`pet model available: ${available}`)
  applyPetVisibility()
}

/** Bring the Live2D pet window back to the front (user request). */
function showPet(): void {
  setPetVisible(true)
}

/** User visibility toggle (tray show/hide row): remember the explicit choice
 *  and apply it against the persona's model availability. */
function setPetVisible(visible: boolean): void {
  petHiddenByUser = !visible
  petFocusRestorePending = false
  persistPetHidden(!visible)
  applyPetVisibility()
}

/** Whether the live2d pet window is on screen — the tray's pet row hides
 *  while it is visible and returns once it is hidden/minimized. A parked pet
 *  still reports isVisible(), so the user's hide choice is part of the state. */
function isPetVisible(): boolean {
  const w = mainWindow
  return w !== null && !w.isDestroyed() && petModelAvailable === true
    && !petHiddenByUser && w.isVisible() && !w.isMinimized()
}

function registerIpc(): void {
  // Wrap every handler with error logging only — success traffic is too
  // noisy on every mouse-move during dragging.
  // The handler's own params are the contract; the channel carries them
  // untyped, so the wrapper takes them erased (`never[]` accepts any
  // signature) and re-asserts only at the call.
  const h = (ch: string, fn: (...args: never[]) => unknown) => {
    ipcMain.handle(ch, async (event, ...args: unknown[]) => {
      try {
        // The shell exposes these to its own documents only; a foreign page
        // (the dsh agents view or a navigated window) must not drive native
        // capability just because it shares the default session.
        const url = event.senderFrame?.url || event.sender.getURL()
        if (!ownsDocument(url)) {
          log.warn(`IPC ${ch} rejected sender: ${url}`)
          return
        }
        return await fn(...(args as never[]))
      } catch (err) {
        log.error(`IPC ${ch} -> throw: ${errorMessage(err)}`)
        throw err
      }
    })
  }

  h('settings:get', () => settings)

  // Desktop updates 鈥?the console's settings row drives dsh's explicit
  // check 鈫?download 鈫?install lifecycle. Automatic checks never download.
  h('updates:status', () => getUpdateState())
  h('updates:check', () => checkForUpdates())
  h('updates:download', (version: string) => downloadUpdate(version))
  h('updates:install', (version: string) => installUpdate(version))
  h('updates:channel:get', () => getUpdateChannel())
  h('updates:channel:set', (next: string) => setUpdateChannel(next === 'stable' ? 'stable' : 'nightly'))

  // Build info 鈥?version + platform + electron + node. Read from
  // package.json once at startup; the renderer uses this for the About
  // panel so the version string never has to be typed twice.
  h('system:info', () => ({
    name: PKG.name,
    version: PKG.version,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    platform: process.platform,
  }))

  // Zod-parsed default settings so the renderer can show "reset to default"
  // affordances without hardcoding any default value on its side.
  // Re-parsed on every call 鈥?cheap, keeps the source of truth in one place.


  // Generic window opener 鈥?pass the registered window name (matches
  // WINDOW_PRESETS keys). Optional second arg opts the window into
  // alwaysOnTop; default is whatever the preset says (usually NOT on top).
  h('window:open', (name: unknown, opts?: { alwaysOnTop?: boolean | 'modal-panel' }) => {
    if (typeof name !== 'string' || !name) {
      throw new Error('window:open requires a non-empty string name')
    }
    return openWindow(name, opts ?? {})
  })

  // Native folder picker 鈥?the upstream-clone "workspace / open folder"
  // lane (GuidWorkspaceFootnote / GuidActionRow `/open`). Parent-less
  // so the dialog can anchor on the focused window from any caller.
  // Native file picker 鈥?the upstream-clone attach / `@`-file lanes. Multi-
  // select, any extension (the sendbox filters supported kinds later).

  // Move an arbitrary window by a relative delta. Seeds the per-window drag
  // target (position + size) from getPosition()/getSize() on the first
  // move of a drag, then accumulates dx/dy without readback 鈥?the readback
  // loop is the DPI rounding drift bug on Windows (see moveToClamped).
  // Size locked at drag start so it can't creep larger on every mousemove.
  function moveBy(win: BrowserWindow, dx: number, dy: number): void {
    let state = dragState.get(win.id)
    if (!state) {
      const [x, y] = win.getPosition()
      const [w, h] = win.getSize()
      state = { x, y, w, h }
      dragState.set(win.id, state)
    }
    state.x += dx
    state.y += dy
    moveToClamped(win, state.x, state.y, state.w, state.h)
  }
  h('settings:update', (patch: unknown) => {
    const parsed = SettingsPatchSchema.safeParse(patch)
    if (!parsed.success) {
      throw new Error(
        'Invalid settings patch: ' + parsed.error.issues.map((i: { message: string }) => i.message).join('; '),
      )
    }
    // The console shows the clean origin; a blur on that field must not
    // erase the `?token=` sign-in saved for the same remote address.
    if (parsed.data.baseUrl !== undefined && settings.baseUrl !== undefined) {
      try {
        const prev = new URL(settings.baseUrl)
        const nextUrl = new URL(parsed.data.baseUrl)
        if (
          prev.searchParams.has('token') &&
          !nextUrl.searchParams.has('token') &&
          prev.origin === nextUrl.origin &&
          prev.pathname === nextUrl.pathname
        ) {
          parsed.data.baseUrl = settings.baseUrl
        }
      } catch {
        /* non-URL patch — schema already validated it, keep as sent */
      }
    }
    const next: ShellSettings = { ...settings, ...parsed.data }
    if (parsed.data.sessionId && parsed.data.sessionId !== settings.sessionId) {
      rebindSession(next)
    } else {
      settings = next
      saveSettings(settings)
    }
    if (parsed.data.alwaysOnTop !== undefined && mainWindow) {
      setAlwaysOnTop(mainWindow, parsed.data.alwaysOnTop)
    }
    // Broadcast new settings to every open window so controlled inputs
    // (checkboxes, etc.) reflect the saved value without close + reopen.
    // Settings are the source of truth on the main side; renderers re-derive.
    const allWins = BrowserWindow.getAllWindows()
    for (const w of allWins) {
      if (!w.isDestroyed()) w.webContents.send('settings:updated', next)
    }
    return settings
  })

  // personas:current resolves the persona bound to the active session
  // (`settings.sessionId`); the backend session fold (`boundPersona`) is the
  // only authority: its route 404s until the agent phase materializes the
  // session, and naming a default here would put an unrelated character on
  // the stage that nothing later corrects. Null means "not resolvable yet" —
  // callers re-pull.

  // Persist the persona's avatar image 鈥?the renderer's Live2D head
  // close-up, captured from the persona editor preview canvas.

  // 鈹€鈹€ Pet window lifecycle 鈹€鈹€ each agent can have its own pet window
  //    on the desktop. The "main" agent always has one (created on app
  //    startup). Other agents get one on demand via pet:open. Closing
  //    hides the window so the agent keeps existing 鈥?pet:close + the
  //    settings toggle is the explicit way to retire it.

  // Pin the SENDER's window above everything (true) or surface it back into
  // the taskbar / Alt+Tab order (false). Each window toggles its own frame  —
  // pet / bubble / voice / settings all call this and each gets the right one.
  ipcMain.handle('window:setAlwaysOnTop', (e, on: boolean) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      setAlwaysOnTop(win, on)
    } catch (err) {
      log.error(`IPC window:setAlwaysOnTop -> throw: ${errorMessage(err)}`)
    }
  })
  // Make the SENDER's window click-through. `forward=true` lets the focused
  // window underneath still receive the click (used when the caller sits
  // on top of interactive UI like the bubble overlay).
  ipcMain.handle('window:setIgnoreMouseEvents', (e, ignore: boolean, forward?: boolean) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      setIgnoreMouseEvents(win, ignore, forward)
    } catch (err) {
      log.error(`IPC window:setIgnoreMouseEvents -> throw: ${errorMessage(err)}`)
    }
  })
  // Move the SENDER's window by a relative delta 鈥?so the pet and every
  // secondary window each move their own frame.
  ipcMain.handle('window:moveBy', (e, dx: number, dy: number) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      moveBy(win, dx, dy)
    } catch (err) {
      log.error(`IPC window:moveBy -> throw: ${errorMessage(err)}`)
    }
  })
  ipcMain.handle('window:dragEnd', (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (win) dragState.delete(win.id)
    } catch (err) {
      log.error(`IPC window:dragEnd -> throw: ${errorMessage(err)}`)
    }
  })
  // Close the SENDER's window 鈥?app quit follows window-all-closed below for
  // the pet. Each secondary window closes its own frame.
  ipcMain.handle('window:close', (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      close(win)
    } catch (err) {
      log.error(`IPC window:close -> throw: ${errorMessage(err)}`)
    }
  })
  // Resize the SENDER's window. Clamped via resizeToFit; ignored on NaN /
  // non-positive inputs. Renderer-driven so any window can self-size.
  ipcMain.handle('window:resizeToFit', (e, width: number, height: number) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        resizeToFit(win, Math.round(width), Math.round(height))
      }
    } catch (err) {
      log.error(`IPC window:resizeToFit -> throw: ${errorMessage(err)}`)
    }
  })
  // Frameless-window controls for the upstream-clone titlebar (min/max/restore).
  // Each acts on the SENDER's own window so the agents panel 鈥?and any other
  // frameless standard window 鈥?drives its own frame. The preload exposes these
  // as window.lucky.window.windowControls.{minimize,maximize,unmaximize,
  // isMaximized}; the maximize/restore transition is emitted back via
  // 'window:maximized-changed' (wired in window-registry) so the titlebar's
  // icon swaps in sync with the OS frame instead of needing a re-query.
  ipcMain.handle('window:isMaximized', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    return Boolean(win && !win.isDestroyed() && win.isMaximized())
  })
  ipcMain.handle('window:minimize', (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      win.minimize()
    } catch (err) {
      log.error(`IPC window:minimize -> throw: ${errorMessage(err)}`)
    }
  })
  ipcMain.handle('window:maximize', (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      if (!win.isMaximized()) win.maximize()
    } catch (err) {
      log.error(`IPC window:maximize -> throw: ${errorMessage(err)}`)
    }
  })
  ipcMain.handle('window:unmaximize', (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win || win.isDestroyed()) return
      if (win.isMaximized()) win.unmaximize()
    } catch (err) {
      log.error(`IPC window:unmaximize -> throw: ${errorMessage(err)}`)
    }
  })

  // 鈹€鈹€ Native theme mirror 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
  // The renderer's theme presenter publishes its preference on
  // html[data-ds-theme-source]; native chrome (title bars, dialogs) follows
  // it instead of the OS while the user pinned light or dark.
  ipcMain.on('theme:set', (_e, value: unknown) => {
    if (value === 'light' || value === 'dark' || value === 'system') {
      nativeTheme.themeSource = value
      syncWindowBackgrounds()
    }
  })

  // 鈹€鈹€ Cross-window chat mirror (pet 鈫?agents) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
  // 鈹€鈹€ Bubble overlay bridge 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
  // The pet window is the source of truth for chat 鈥?it pushes the
  // render-ready bubble list + head anchor, main forwards to the overlay.
  // Anchor arrives in PET client coords; main translates into overlay coords
  // (see sendBubbleAnchor) so the overlay needs no screen knowledge.
  h('bubble:show', () => {
    createBubbleOverlay()
    bubbleVis.show()
    sendBubbleAnchor()
    return true
  })
  h('bubble:push-anchor', (client: unknown) => {
    const c = client as { x?: unknown; y?: unknown } | undefined
    if (typeof c?.x === 'number' && typeof c.y === 'number') {
      lastHeadClient = { x: c.x, y: c.y }
      sendBubbleAnchor()
    }
    return true
  })
  h('bubble:empty', () => {
    bubbleVis.hide()
    return true
  })
  // ── Voice dictation (registered STT provider) ───────────────────────
  // The pet window owns the mic + AudioWorklet and streams 16 kHz mono PCM
  // here; the provider seam (@lucky/stt, reached through ./stt.ts) accumulates it and decodes on
  // stop, emitting voice:transcript / voice:listening / voice:status back to
  // THIS sender. start/stop round-trip (invoke); audio is fire-and-forget.
  ipcMain.handle('voice:start', (e, opts) => startVoice(e.sender, (opts ?? {}) as { modelId?: string }))
  ipcMain.on('voice:audio', (e, buf) => {
    feedVoice(e.sender, Buffer.from(buf as ArrayBuffer))
  })
  ipcMain.handle('voice:stop', (e) => { stopVoice(e.sender) })
  // Settings-panel IPCs: list / pre-download / remove the cached model so
  // users can pre-load it instead of waiting on the first hotkey press.
  ipcMain.handle('voice:models:list', () => listVoiceModels())
  ipcMain.handle('voice:models:download', (e, modelId: string) => downloadVoiceModel(e.sender, modelId))
  ipcMain.handle('voice:models:remove', (_e, modelId: string) => removeVoiceModel(modelId))
  ipcMain.handle('voice:models:pause', (_e, modelId: string) => pauseVoiceDownload(modelId))
  ipcMain.handle('voice:models:resume', (e, modelId: string) => {
    // Always start a fresh download 鈥?the partial on disk will be picked up
    // via Range. The state map only tracks an in-flight entry; once
    // paused/cancelled it's deleted and resume simply restarts ensureModel.
    void downloadVoiceModel(e.sender, modelId).catch(() => {
      /* surfaced via toast */
    })
    return true
  })
  ipcMain.handle('voice:models:cancel', async (_e, modelId: string) => {
    // cancelVoiceDownload awaits the download loop's ws.close() so the file
    // handle is released before we delete the partial.
    await cancelVoiceDownload(modelId)
    await removeVoiceModel(modelId).catch(() => {})
    return true
  })
  // Global voice-input hotkey. The pet pushes its stored chord (e.g. `ctrl+t`)
  // here; main registers it OS-wide so dictation toggles while another app has
  // focus. globalShortcut delivers presses only (no keyup), so the pet treats
  // each `voice:hotkey` event as start/stop. Tracked apart from the live2d
  // bindings so re-registering one never clears the other.
  const voiceHotkeyModifiers: Record<string, string> = {
    ctrl: 'Control',
    meta: process.platform === 'darwin' ? 'Command' : 'Super',
    alt: 'Alt',
    shift: 'Shift',
  }
  const voiceHotkeyKeys: Record<string, string> = {
    space: 'Space',
    arrowup: 'Up',
    arrowdown: 'Down',
    arrowleft: 'Left',
    arrowright: 'Right',
    enter: 'Return',
    escape: 'Esc',
  }
  const toVoiceAccelerator = (stored: string): string | null => {
    const parts = stored.split('+').map(p => p.trim()).filter(Boolean)
    const key = parts.pop()
    if (!key) return null
    const lower = key.toLowerCase()
    const mapped = voiceHotkeyKeys[lower] ?? (key.length === 1 ? key.toUpperCase() : key)
    const mods = parts
      .map(m => voiceHotkeyModifiers[m.toLowerCase()])
      .filter((m): m is string => Boolean(m))
    return [...new Set(mods), mapped].join('+')
  }
  let registeredVoiceHotkey: string | null = null
  h('voice:hotkey:register', (raw: unknown) => {
    if (registeredVoiceHotkey) {
      try {
        globalShortcut.unregister(registeredVoiceHotkey)
      } catch {
        /* ignore */
      }
      registeredVoiceHotkey = null
    }
    if (typeof raw !== 'string' || !raw.trim()) return
    const accelerator = toVoiceAccelerator(raw)
    if (!accelerator) return
    try {
      const ok = globalShortcut.register(accelerator, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        mainWindow.webContents.send('voice:hotkey')
      })
      if (ok) registeredVoiceHotkey = accelerator
      else log.warn(`voice hotkey could not be registered: ${accelerator}`)
    } catch (err) {
      log.warn(`voice hotkey invalid (${accelerator}): ${errorMessage(err)}`)
    }
  })

  // Global hotkey registration (VTube Studio parity) 鈥?the renderer pushes
  // the active global-scope bindings on every settings change; main
  // unregisters the previous set then registers the new one via Electron's
  // `globalShortcut`. Each fire posts the action to the backend bus; the pet
  // window owns the StageController and executes it.
  let registeredHotkeys = new Map<string, boolean>()
  ipcMain.handle('live2d:hotkeys:register', (_e, raw: unknown) => {
    for (const k of registeredHotkeys.keys()) {
      try {
        globalShortcut.unregister(k)
      } catch {
        /* ignore */
      }
    }
    registeredHotkeys = new Map()
    if (!Array.isArray(raw)) return
    for (const b of raw) {
      const key = (b as { key?: unknown }).key
      if (typeof key !== 'string' || !key) continue
      try {
        const ok = globalShortcut.register(key, () => {
          const action = (b as { action?: Record<string, unknown> }).action
          if (!action) return
          void apiRpc(BASE_URL, 'live2d.dispatch', action).catch((err: unknown) => { log.warn(`live2d hotkey dispatch failed: ${errorMessage(err)}`) })
        })
        if (ok) registeredHotkeys.set(key, true)
      } catch {
        /* invalid accelerator 鈥?skip */
      }
    }
  })

  // Tray popup window: the tray document reports its measured box (which both
  // anchors and shows it), closes itself, and reads the live open/visibility
  // state so a cold-load open cannot race the `tray:open` push.
  h('tray:fit', (width: number, height: number) => fitTrayMenu(width, height))
  h('tray:close', () => {
    closeTrayMenu()
    return true
  })
  h('tray:state', () => trayWindowState())
  h('tray:ready', () => trayWindowReady())
  h('window:showPet', () => { showPet() })
  h('window:setPetVisible', (visible: boolean) => { setPetVisible(visible) })
  h('window:setPetModelAvailable', (available: boolean) => { reportPetModelAvailable(available) })
  h('window:isPetVisible', () => isPetVisible())
  h('app:quit', () => { app.quit() })
}

/** Register the OS windows installed client plugins declare. Non-fatal: an
 *  unanswered manifest just means no plugin windows this launch. Presets are
 *  registered dynamically 鈥?the static preset table stays hand-authored. */
async function registerPluginWindows(): Promise<void> {
  try {
    const res = await apiFetch(`${BASE_URL}/client-plugins/manifest.json`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as ClientPluginManifest
    for (const row of Array.isArray(body.plugins) ? body.plugins : []) {
      for (const w of row.windows ?? []) {
        // A plugin must not shadow a core window registered below.
        if (Object.hasOwn(WINDOW_PRESETS, w.id)) {
          log.warn(`client plugin ${row.id}: window ${w.id} collides with a core preset 鈥?skipped`)
          continue
        }
        registerDynamicPreset(w.id, {
          title: w.title,
          width: w.width,
          height: w.height,
          minWidth: w.minWidth,
          minHeight: w.minHeight,
          alwaysOnTop: w.alwaysOnTop,
          hideOnClose: w.hideOnClose,
          chrome: 'frameless',
        })
        registerWindow(w.id, (preset, opts) => buildStandardWindow(w.id, preset, opts))
      }
    }
  } catch (e) {
    log.warn(`client plugin windows unavailable: ${errorMessage(e)}`)
  }
}

app
  .whenReady()
  .then(() => {
    log.info('whenReady entered')
    setDesktopLocale(app.getLocale())
    // Model bytes from this machine, always: the tree is the one the backend
    // reads anyway, so serving it over loopback is strictly faster than
    // streaming it back and is never worse. `startLocalLive2d` answers null on
    // a machine with no tree (a browser-only install, a fresh profile), and the
    // client then keeps the backend's URL. Resolved before any window exists  —
    // the CSP and the preload both need the origin, and a window that loaded
    // first would fetch its model under a policy that forbids the origin.
    return startLocalLive2d().then((base) => {
      localLive2dBase = base
      // The preload reads this (sandbox is off for every Lucky window), which
      // is how the client module finds the local tree without an IPC round
      // trip on the first-paint path.
      if (base !== null) process.env.LUCKY_LIVE2D_LOCAL = base
    })
  })
  .then(async () => {
    // A remote address carrying a `?token=` (the `lucky web` printed URL) signs
    // this shell in first: the 303 mints the browser-auth cookie into the
    // shared Electron session, and every window/API call after it rides that
    // cookie exactly like a browser tab does.
    if (REMOTE_TOKEN_URL !== null) {
      try {
        const res = await session.defaultSession.fetch(REMOTE_TOKEN_URL, { credentials: 'include' })
        await res.body?.cancel()
        if (!res.ok) log.warn(`remote sign-in failed: HTTP ${res.status}`)
      } catch (e) {
        log.warn(`remote sign-in failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    // An OS session end cannot wait for a dialog; dsh answers it as a force quit.
    if (process.platform !== 'win32') powerMonitor.on('shutdown', markSessionEnding)

    // 鈹€鈹€ Content-Security-Policy 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
    // Lucky's own documents only: every window shares the default session, and
    // the agents view shows the dsh host's page, which carries an inline boot
    // script and needs eval 鈥?a lucky CSP over that foreign document blanks the
    // whole surface in a packaged run. Must run before any window is created so
    // the first load already carries the header.
    // The local model server is a second origin the stage reads textures and
    // the moc3 from, so every directive that admits model bytes has to name it.
    const localModel = localLive2dBase === null ? '' : ` ${localLive2dBase}`
    const csp = [
      "default-src 'self'",
      "script-src 'self' blob:", // plugin bundles load as Blob modules
      "style-src 'self' 'unsafe-inline'", // React inline styles + PIXI
      // The model's textures and the persona avatars come from the backend,
      // which is a different origin from the app scheme's document. Custom
      // provider icons may be data URLs or a pasted https image.
      `img-src 'self' data: blob: https: ${BASE_URL}${localModel}`,
      "font-src 'self' data:",
      `media-src 'self' data: blob: ${BASE_URL}${localModel}`,
      // Both loopback spellings: the backend now announces `127.0.0.1`, an
      // install upgrading from the `localhost` era still has that one stored,
      // and the two are different origins to the CSP.
      "connect-src 'self' data: blob: ws: http://localhost:* http://127.0.0.1:* " + BASE_URL + localModel,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-src 'self'",
    ].join('; ')

    // The VitePress guide is a static, first-party document but ships inline
    // theme/site-data scripts; relax only its inline-script rule.
    const docsCsp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https:",
      "font-src 'self' data:",
      "media-src 'self' data: blob:",
      "frame-src 'self'",
    ].join('; ')
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (!ownsDocument(details.url)) {
        callback({ responseHeaders: details.responseHeaders })
        return
      }
      const docs = new URL(details.url).pathname.startsWith('/plugin-docs/')
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [docs ? docsCsp : csp],
        },
      })
    })

    // Hide the OS-drawn application menu 鈥?Electron's default on Windows puts
    // it inside the title bar, which clashes with our custom chrome. Right-
    // click context menus still work via the renderer's React onContextMenu.
    Menu.setApplicationMenu(null)
    // The handler must run after app is ready (protocol.handle reads
    // defaultSession, which requires ready state).
    registerAppProtocol()
    // Register every named OS window. Adding a new window = one entry in
    // WINDOW_PRESETS + one registerWindow call here. Factories pass through
    // to buildStandardWindow (chrome, preload, loadURL, alwaysOnTop layering).
    registerWindow('console', (preset, opts) => buildStandardWindow('console', preset, opts))

    // Agents window loads the dsh host web UI with Lucky branding.
    // Starts with a placeholder page while the backend pushes host readiness.
    registerWindow('agents', (preset, opts) => {
      const win = buildStandardWindow('agents', preset, opts)
      // Subscribe to pushed dsh readiness + load
      setupAgentsWindow(win, BASE_URL)
      return win
    })

    createWindow()
    registerIpc()
    registerDshOpenSession()
    registerFlyoutIpc(() => mainWindow)
    registerAskIpc(() => mainWindow)
    registerApprovalIpc()
    // The always-present way back: the pet has no taskbar button and the
    // console/agents windows hide on close. Right-click opens the popup whose
    // rows window plugins register through the tray document; left-click
    // brings the pet back.
    setupTray(ICON_PATH, { isPetVisible, isPetAvailable: () => petModelAvailable === true })
    log.info(`lucky-live2d started, sessionId=${settings.sessionId}, baseUrl=${BASE_URL}`)
    // Warm up the heavy settings + agents windows in the background: each is
    // its own renderer process, so a first open would otherwise pay the full
    // chunk-load + React mount cost. Pre-creating them hidden means the first
    // open is just a show(). Staggered + delayed so the pet window boots first
    // and the two renderers don't compete for CPU/disk at the same instant.
    // Warm the heavy settings/agents windows only after the pet has had its
    // first paint budget: starting them at 2s competed with the Live2D
    // model/texture decode on the same CPU and disk.
    setTimeout(() => warmupWindow('console'), 10_000)
    setTimeout(() => warmupWindow('agents'), 12_000)
    // Pre-create/render the lightweight tray popup early; it stays hidden and
    // only shows once it reports a measured fit on right-click.
    setTimeout(() => { warmupTrayMenu() }, 1_000)

    // The pet window is already on screen; the backend (and everything that
    // depends on it) starts behind it 鈥?dsh's shape. The renderer paints its
    // own connection state while the host comes up, so a slow boot delays data,
    // never the window. A spawned backend reports its listener bind over IPC;
    // an adopted or external one is polled.
    void (async () => {
      if (REMOTE_ORIGIN === null) {
        await startBundledBackend(BASE_URL)
        // The backend's active-session pointer is in-memory and starts empty;
        // this file's copy is what survives, so a supervised respawn re-binds.
        backendHost()?.onRespawnReady(() => {
          void restoreRememberedSession()
          void refreshAgentUpdate()
        })
        void refreshAgentUpdate()
      }
      await registerPluginWindows()
      warmupTrayMenu()
      await restoreRememberedSession()
    })().catch((e: unknown) => { log.warn(`post-window backend startup: ${e instanceof Error ? e.message : String(e)}`) })

    // Auto-update last: a packaged app checks the feed once the windows are up,
    // downloads in the background, and the next quit installs it through the
    // coordinator's gated handoff. A source run has no feed and no prepared
    // package, so the loop never starts.
    if (autoUpdateAvailable() || REMOTE_ORIGIN === null) {
      stopAutoUpdate = await startAutoUpdate({ baseUrl: BASE_URL, localBackend: REMOTE_ORIGIN === null })
      log.info('auto-update armed')
    }
  })
  .catch((e: unknown) => {
    // The cause, always: this is the only account of a boot that died before a
    // window existed, and "app init failed" on its own left the operator 鈥?    // and the log 鈥?with nothing to act on.
    log.error({ err: e }, 'app init failed')
  })

/** Guards the quit handoff: `quitHandoff` holds a second quit request off
 *  while the confirmation/teardown runs, `quitAllowed` opens the gate once the
 *  backend is down or the installer has taken the quit. dsh asks only when the
 *  Host reports work to interrupt; the installer and an OS session end are
 *  force paths that never ask. */
let quitting = false
let quitHandoff = false
let quitAllowed = false
let skipQuitConfirmation = false

/** A force request (Ctrl+C/SIGTERM, installer, OS shutdown) never asks. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  quitConfirmation.dispose()
  app.quit()
}

// Ctrl+C in the terminal that launched the app is dsh's force-quit path: no
// task confirmation, straight through the backend handoff.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { quitWithoutConfirmation() })
}
const quitConfirmation = new DesktopQuitConfirmation({
  inspect: () => backendHost()?.inspectQuit(),
  show: options => dialog.showMessageBox(options),
  focus: () => { if (process.platform === 'darwin') app.focus({ steal: true }) },
})
app.on('before-quit', (e) => {
  // The installer's quit is its own handoff: preparation already stopped the
  // backend, so this handler must not prevent or repeat the teardown.
  if (isInstallerOwnsQuit()) {
    markAppQuitting()
    quitConfirmation.dispose()
    stopAutoUpdate?.()
    return
  }
  if (quitAllowed) return
  e.preventDefault()
  if (quitting) return
  // A second quit while the box is open joins it (and raises it on macOS)
  // instead of stacking another decision.
  if (quitHandoff) {
    void quitConfirmation.confirm().catch((error: unknown) => {
      log.warn(`quit confirmation failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return
  }
  quitHandoff = true
  void (async () => {
    // dsh's confirmation: only work that would be interrupted is worth an ask.
    if (!skipQuitConfirmation && !isSessionEnding()) {
      let approved = true
      try {
        approved = await quitConfirmation.confirm()
      } catch (error) {
        log.warn(`quit confirmation failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      // A force request during the open box flips this after the await.
      // eslint-disable-next-line typescript/no-unnecessary-condition
      if (!approved && !skipQuitConfirmation) {
        quitHandoff = false
        return
      }
    }
    quitting = true
    // Let hideOnClose windows die instead of re-hiding 鈥?without this a hidden
    // console/agents window would keep the process alive and the app would hang.
    markAppQuitting()
    quitConfirmation.dispose()
    // The backend gets a chance to put itself away FIRST: its embedded dsh host
    // binds a port of its own, and a killed process leaves it held for the next
    // launch. A failed stop is a log fact, never a reason to trap the quit  —
    // dsh catches every cleanup failure and still re-issues app.quit().
    try {
      await stopBundledBackend()
    } catch (error) {
      log.warn(`backend stop failed, quitting anyway: ${error instanceof Error ? error.message : String(error)}`)
    }
    // The disposer only detaches listeners, so it must not run before the
    // installer has been handed off (it has not been, on this path).
    stopAutoUpdate?.()
    quitAllowed = true
    app.quit()
  })()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  quitConfirmation.dispose()
  disposeTray()
  // The loopback model server holds a listening socket; releasing it here keeps
  // a reloaded dev shell from leaking a port per restart.
  stopLocalLive2d()
})

// Links render as target="_blank", which Electron's default turns into a
// popup BrowserWindow. Route every webContents' window.open (including the
// agents window's dsh app) to the OS browser instead; anything not http(s)
// is dropped rather than handed to the shell. The DevTools shortcut installs
// here too, so every surface 鈥?every window, and the child WebContentsViews
// that own the focus inside one 鈥?answers F12.
app.on('web-contents-created', (_e, wc) => {
  hookDevtoolsShortcut(wc)
  // The preload bridge is only safe on app documents; a navigate away (link,
  // redirect, in-page location change) must not carry window.lucky with it.
  wc.on('will-navigate', (event, url) => {
    if (!ownsDocument(url)) event.preventDefault()
  })
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
})

// Any helper process dying (GPU, utility, renderer without a window hook)
// 鈥?paired with render-process-gone for the invisible-window forensics.
app.on('child-process-gone', (_e, details) => {
  if (isAppQuitting()) return
  log.warn(`child-process-gone (${details.type}): ${details.reason} exitCode=${details.exitCode}`)
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
