import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { app, BrowserWindow, ipcMain, protocol, screen, Menu, globalShortcut, session, shell } from 'electron'
import { WINDOW_LIMITS } from '@lucky/contracts/app-config.js'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import type {
  Settings,
  MessageCursorPage,
  BackendEnvelope,
} from '@lucky/contracts/types.js'
import type { ProviderMeta } from '@lucky/settings'
import type { ClientPluginManifest } from '@lucky/contracts/client-plugins.js'
import { WINDOW_DEFAULTS, WINDOW_PRESETS, ICON_PATH } from './window-options.js'
import { loadSettings, saveSettings, SettingsPatchSchema } from './settings.js'
import { APP_SCHEME_PRIVILEGES, appUrl, ownsDocument, registerAppProtocol } from './web-document.js'
import { setAlwaysOnTop, setIgnoreMouseEvents, close, resizeToFit, moveToClamped, recompose, keepTopmost } from './window-control.js'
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
} from './window-registry.js'
import { registerFlyoutIpc, isFlyoutOpen } from './flyout.js'
import { setupTray, disposeTray } from './tray.js'
import { registerAskIpc } from './ask.js'
import { registerApprovalIpc } from './approval.js'
import { registerDshOpenSession, setupAgentsWindow } from './agents-dsh.js'
import { startBundledBackend, stopBundledBackend, backendHost } from './backend.js'
import { autoUpdateAvailable, installPreparedUpdate, preparedUpdateVersion, startAutoUpdate } from './update.js'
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

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('main')
import { errorMessage } from '@lucky/util-core/errors.js'

// Register the app scheme as privileged BEFORE app is ready — it is the origin
// every window's document comes from.
protocol.registerSchemesAsPrivileged([APP_SCHEME_PRIVILEGES])

// ANGLE backend selection. Default is D3D11 (set explicitly for clarity):
// on the NVIDIA dGPU — where the app should be pinned via Windows Graphics
// Settings ("high performance") — D3D11 is the standard path and composites
// transparent windows correctly (bubble overlay included). The historical
// `use-angle=gl` pin existed because this machine's AMD iGPU runs a 2020
// driver whose D3D11 path crashes; but under WGL the GPU compositor never
// presents a pure-DOM transparent window (the bubble overlay reports
// visible + healthy DOM yet paints nothing — WebGL canvases like the pet
// still show). So: D3D11 on the dGPU fixes the bubbles. To fall back to the
// old iGPU-safe GL pin, run with LUCKY_ANGLE=gl. The watchdog/blocklist
// switches stay: they keep Chromium from disabling the GPU on flaky
// hardware either way. Before ready.
// Before any output: the Electron main process shares the launching console,
// whose default code page mangles the `[backend] …` lines it forwards.
ensureUtf8Console()

app.commandLine.appendSwitch('use-angle', process.env.LUCKY_ANGLE ?? 'd3d11')
app.commandLine.appendSwitch('disable-gpu-watchdog')
app.commandLine.appendSwitch('ignore-gpu-blocklist')

// App identity for the Windows taskbar / Task Manager — without this the
// running app shows as "Electron". Safe to call before ready; does not
// touch the userData path (unlike app.setName).
app.setAppUserModelId('Lucky Live2D')


// Read once at startup; the renderer queries this through `system:info`.
// `app.getAppPath()` is the canonical root (works in both dev and the bundled `out/` build).
const PKG = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf-8')) as {
  version: string
  name: string
}

let mainWindow: BrowserWindow | null = null
/** Auto-update loop, armed only in a packaged run. */
let stopAutoUpdate: (() => void) | null = null
let settings: Settings = loadSettings()
// Per-window drag target keyed by BrowserWindow.id — frozen at drag start
// (position + size) so we never read getSize() back during moves. Reading
// it back on every mousemove is what feeds the Windows DPI rounding drift
// loop (see moveToClamped); a transparent frameless window creeps larger
// without the size freeze.
const dragState = new Map<number, { x: number; y: number; w: number; h: number }>()

// DevTools shortcut — installed on EVERY webContents from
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

// Fullscreen click-through overlay above the pet — chat bubbles live in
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
        // Re-layer into the DWM z-order — a transparent click-through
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

function reassertPet(): void {
  const w = mainWindow
  if (!w || w.isDestroyed() || isAppQuitting()) return
  if (!w.isVisible()) {
    w.showInactive()
    recompose(w)
    log.info('pet window was hidden — re-shown')
    return
  }
  if (getWindow('ask')?.isVisible() || getWindow('approval')?.isVisible() || isFlyoutOpen()) {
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

  void mainWindow.loadURL(appUrl({}))
  log.info(`renderer: ${appUrl({})}`)
  // A failed renderer load never reaches ready-to-show, so the window stays
  // hidden with zero signal — this listener is the only trace it happened.
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, description, url) => {
    if (errorCode === -3) return // ABORTED — routine navigation cancel
    log.warn(`renderer load failed (${errorCode}): ${description} ${url}`)
  })
  mainWindow.webContents.on('did-finish-load', () => { log.info('did-finish-load') })
  // Preload parse/throw — the exact failure class that silently kills the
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
    log.info('ready-to-show → show()')
    mainWindow?.show()
    // A transparent frameless HWND gains nothing from show() alone on
    // Windows — force one composed frame so the first paint is real.
    if (mainWindow) recompose(mainWindow)
    // Only once the first paint exists: the watchdog re-shows a window it
    // finds hidden, and a slow first load must not reveal a blank one.
    startPetWatchdog()
    // visible=true + sane bounds while the user sees nothing = the window
    // IS on screen but paints nothing (transparent/empty) — the split
    // between "never shown" and "shown but physically invisible".
    log.info(
      `[boot] pet window shown, visible=${mainWindow?.isVisible()}, bounds=${JSON.stringify(mainWindow?.getBounds())}`,
    )
    // Pet window keeps the default click semantics so every click within
    // the pet rect is delivered to the renderer. setIgnoreMouseEvents here
    // would prevent model-area clicks from reaching PIXI (breaks the
    // click-reaction feature). The renderer's CSS uses `pointer-events: none`
    // on `.root` and `pointer-events: auto` on the stage canvas, action panel,
    // input, and bubbles to route events to the right React handlers.
  })

  // Pipe renderer console output into the main process log so we can see
  // it in the terminal (no DevTools needed).
  mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    // Electron's console-message level is 0=verbose 1=info 2=warning 3=error.
    const tag = ['verbose', 'info', 'warn', 'error'][level] ?? 'log'
    log[tag === 'error' ? 'error' : tag === 'warn' ? 'warn' : 'info'](
      `[renderer ${tag}] ${message} (${source}:${String(line)})`,
    )
  })

  // Suppress Electron's default context menu. The renderer's React
  // onContextMenu opens the custom action panel — without this the OS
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
    // firing — quit explicitly so before-quit marks quitting and the hidden
    // windows get destroyed instead of re-hidden, letting the process exit.
    if (process.platform !== 'darwin') app.quit()
  })

  // Window sizing is renderer-driven via window:resizeToFit — the bubble
  // stack can grow up without being clipped at the top of the pet window.
  // Renderer chooses width = WINDOW_DEFAULTS.width (desktop-pet look) and
  // height = max(WINDOW_DEFAULTS.height, bubble + model + input).

  setAlwaysOnTop(mainWindow, settings.alwaysOnTop)

  // Whenever the pet window moves or resizes, the head's screen position
  // changes — re-translate the held client anchor and push the new screen
  // anchor to the bubble overlay so the stack follows the character.
  mainWindow.on('move', () => {
    sendBubbleAnchor()
  })
  mainWindow.on('resize', () => {
    sendBubbleAnchor()
  })

  startCursorTracker()
}

// Last bubble snapshot the pet pushed — held so a replay can fire when the
// overlay finishes loading (it may mount after the first reply already streamed in).
let lastBubbles: unknown = null



// Global cursor tracker — the pet follows the cursor anywhere on the virtual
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

/** The windows that carry a stage — the pet's, and only the pet's. */
function livePetWindows(): BrowserWindow[] {
  return mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : []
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
// bubbles above the pet's head. Idempotent — lives the whole app lifetime,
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
      // bubble updates — perceived as sluggish bubble streaming.
      backgroundThrottling: false,
      preload: findPreloadScript(),
    },
  })
  // Display-only click-through: events pass straight through to windows
  // beneath WITHOUT being routed through this renderer. `forward: true` would
  // make the OS forward every mouse-move across the whole screen into this
  // process (continuous IPC + hit-test work) for nothing — the bubble
  // surface has no mouse handlers, so there is nothing to receive them.
  bubbleOverlayWin.setIgnoreMouseEvents(true, { forward: false })
  // Pipe the overlay renderer's console into the main log. This window has
  // no DevTools shortcut, so without this a render error or a missed IPC
  // event here is completely invisible — which is why "bubbles don't show"
  // had no clue in the terminal.
  bubbleOverlayWin.webContents.on('console-message', (_e, level, message, line, source) => {
    const tag = ['verbose', 'info', 'warn', 'error'][level] ?? 'log'
    log[tag === 'error' ? 'error' : tag === 'warn' ? 'warn' : 'info'](
      `[bubble ${tag}] ${message} (${source}:${String(line)})`,
    )
  })
  void bubbleOverlayWin.loadURL(appUrl({ window: 'bubbles' }))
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
  if (!mainWindow || mainWindow.isDestroyed() || !lastHeadClient) return
  const [px, py] = mainWindow.getPosition()
  const [ox, oy] = bubbleOverlayWin.getPosition()
  bubbleOverlayWin.webContents.send('bubble:anchor', {
    x: px + lastHeadClient.x - ox,
    y: py + lastHeadClient.y - oy,
  })
}

// Re-bind a different sessionId to the pet window — settings follow, and the
// renderer re-reads the persona triple off the broadcast below.
function rebindSession(newSessionId: string): void {
  settings = { ...settings, sessionId: newSessionId }
  saveSettings(settings)
  // The window's own state, not a file observation: the WebSocket carries
  // persona and config writes, but nothing announces "this window now follows
  // another session". Every window hears it — the session id is global, and
  // the console's session-keyed reads (effort, memory) follow it.
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    w.webContents.send('settings:updated', settings)
    if (w === mainWindow) w.webContents.send('session:switched', { sessionId: newSessionId })
  }
}

function registerIpc(): void {
  // Wrap every handler with error logging only — success traffic is too
  // noisy on every mouse-move during dragging.
  // The handler's own params are the contract; the channel carries them
  // untyped, so the wrapper takes them erased (`never[]` accepts any
  // signature) and re-asserts only at the call.
  const h = (ch: string, fn: (...args: never[]) => unknown) => {
    ipcMain.handle(ch, async (_e, ...args: unknown[]) => {
      try {
        return await fn(...(args as never[]))
      } catch (err) {
        log.error(`IPC ${ch} -> throw: ${errorMessage(err)}`)
        throw err
      }
    })
  }

  h('settings:get', () => settings)

  // Build info — version + platform + electron + node. Read from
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
  // Re-parsed on every call — cheap, keeps the source of truth in one place.


  // Generic window opener — pass the registered window name (matches
  // WINDOW_PRESETS keys). Optional second arg opts the window into
  // alwaysOnTop; default is whatever the preset says (usually NOT on top).
  h('window:open', (name: unknown, opts?: { alwaysOnTop?: boolean | 'modal-panel' }) => {
    if (typeof name !== 'string' || !name) {
      throw new Error('window:open requires a non-empty string name')
    }
    return openWindow(name, opts ?? {})
  })

  // Native folder picker — the upstream-clone "workspace / open folder"
  // lane (GuidWorkspaceFootnote / GuidActionRow `/open`). Parent-less
  // so the dialog can anchor on the focused window from any caller.
  // Native file picker — the upstream-clone attach / `@`-file lanes. Multi-
  // select, any extension (the sendbox filters supported kinds later).

  // Move an arbitrary window by a relative delta. Seeds the per-window drag
  // target (position + size) from getPosition()/getSize() on the first
  // move of a drag, then accumulates dx/dy without readback — the readback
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
    const next: Settings = { ...settings, ...parsed.data }
    if (parsed.data.sessionId && parsed.data.sessionId !== settings.sessionId) {
      rebindSession(parsed.data.sessionId)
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

  // personas:current resolves the persona bound to the live-config
  // session (`live2d-config.json.sessionId`, via sessionIdForSender's
  // settings fallback — pet `?agent=` overrides still win per window).
  // The backend session fold (`boundPersona`) is the only authority: its
  // route 404s until the dsh phase materializes the session, and naming a
  // default here would put an unrelated character on the stage that nothing
  // later corrects. Null means "not resolvable yet" — callers re-pull.

  // Persist the persona's avatar image — the renderer's Live2D head
  // close-up, captured from the persona editor preview canvas.

  // Backend HTTP calls — main forwards IPCs from the settings window's
  // Sessions/Backend/Tools panels to the lucky HTTP API at apiBaseUrl.
  // Read paths fall through to null on failure (renderer's EmptyState
  // catches it). Write paths return a discriminated BackendResult so the
  // caller can surface the backend's actual error field (a generic
  // "后端不可达" used to fire for valid 400s too).
  type BackendResult<T> = BackendEnvelope<T>

  /** Backstop for every backend call — the backend's own bounds (MCP probe
   *  15s, connect settle 30s) are the real limits; this guarantees a request
   *  that never answers can't hold a renderer-side lock (or a panel spinner)
   *  forever. */
  const BACKEND_TIMEOUT_MS = 60_000

  /** Timeout-aware error text for the fetch-layer catch below. */
  function fetchFailMsg(e: unknown): string {
    const err = e as Error
    return err.name === 'TimeoutError' ? `后端超过 ${BACKEND_TIMEOUT_MS / 1000}s 未响应` : errorMessage(err)
  }

  async function backendGet<T>(path: string): Promise<T | null> {
    try {
      const res = await fetch(`${settings.apiBaseUrl}${path}`, { signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS) })
      if (!res.ok) return null
      return (await res.json()) as T
    } catch (e) {
      log.error(`backend GET ${path} failed: ${fetchFailMsg(e)}`)
      return null
    }
  }

  async function backendPost<T>(path: string, body: unknown): Promise<BackendResult<T>> {
    let res: Response
    try {
      res = await fetch(`${settings.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      })
    } catch (e) {
      const msg = fetchFailMsg(e)
      log.error(`backend POST ${path} failed: ${msg}`)
      return { ok: false, status: 0, error: msg }
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown }
      return {
        ok: false,
        status: res.status,
        error: typeof errBody.error === 'string' ? errBody.error : `HTTP ${res.status}`,
        // Probe verdicts ride the error body (401/403 = alive but unauthenticated)
        // — surfaced so callers can distinguish them from real failures.
        needsAuth: typeof errBody.needsAuth === 'boolean' ? errBody.needsAuth : undefined,
      }
    }
    return { ok: true, data: (await res.json()) as T }
  }
  async function backendPut<T>(path: string, body: unknown): Promise<BackendResult<T>> {
    let res: Response
    try {
      res = await fetch(`${settings.apiBaseUrl}${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      })
    } catch (e) {
      const msg = fetchFailMsg(e)
      log.error(`backend PUT ${path} failed: ${msg}`)
      return { ok: false, status: 0, error: msg }
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown }
      return {
        ok: false,
        status: res.status,
        error: typeof errBody.error === 'string' ? errBody.error : `HTTP ${res.status}`,
        // Probe verdicts ride the error body (401/403 = alive but unauthenticated)
        // — surfaced so callers can distinguish them from real failures.
        needsAuth: typeof errBody.needsAuth === 'boolean' ? errBody.needsAuth : undefined,
      }
    }
    return { ok: true, data: (await res.json()) as T }
  }

  // Persona-only rebind — updates the session's persona without changing
  // the active session. The flyout calls this so picking a character
  // doesn't kick the user into a different conversation thread.
  // Cursor-paged transcript window (MessageCursorPage parity) — the
  // SessionDetail modal + conversation page page backward through a
  // 1000+ message history instead of mounting it all at once.
  h(
    'sessions:messages',
    (params: {
      id: string
      limit?: number
      before?: string
      anchorMessageId?: string
      contentMode?: 'compact' | 'full'
    }) => {
      const qs = new URLSearchParams()
      if (params.limit !== undefined) qs.set('limit', String(params.limit))
      if (params.before) qs.set('before', params.before)
      if (params.anchorMessageId) qs.set('anchor_message_id', params.anchorMessageId)
      if (params.contentMode) qs.set('content_mode', params.contentMode)
      const q = qs.toString()
      return backendGet<MessageCursorPage>(`/api/v1/sessions/${params.id}/messages${q ? `?${q}` : ''}`)
    },
  )


  // TTS engine registry — the renderer reads the wired-up engines + active
  // defaults.tts.primary. Backend derives from loadConfig(); we proxy.
  // Create a TTS engine — appends a TTS model to a provider and optionally
  // makes it active. Surfaces the Zod / 4xx message as-is so the modal can
  // show it without a translation layer.
  h(
    'tts:create-engine',
    (body: { providerId: string; modelId: string; displayName: string; url: string; setActive?: boolean }) =>
      backendPost<
        | {
          ok: boolean
          engineId: string
          active: string
          engines: { id: string; displayName: string; providerId: string; modelId: string }[]
        }
        | { error: string }
      >('/api/v1/tts/engines', body),
  )
  // Patch an engine's displayName + url. `setActive` also moves
  // defaults.tts.primary. Backend returns the refreshed row + full list +
  // new active id so the renderer can replace list state in one IPC call.
  h(
    'tts:update-engine',
    (providerId: string, modelId: string, body: { displayName: string; url: string; setActive?: boolean }) =>
      backendPut<
        | {
          ok: true
          engine: { id: string; displayName: string; providerId: string; modelId: string; url?: string }
          engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[]
          active: string
        }
        | { error: string }
      >(`/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`, body),
  )
  // Delete an engine — backend may roll defaults.tts.primary to the next
  // remaining engine; returned `engines` reflects post-delete state.

  // Providers — effective list + catalog browse + CRUD over ~/.lucky/providers.json.
  // List returns the merged view (config.json seed + local).
  // Deep preview of one catalog provider (+ optional pinned model) — the
  // hub detail view's data. `source` picks the catalog source (defaults to
  // models.dev on the backend).
  h(
    'providers:add',
    (
      name: string,
      body: {
        baseUrl: string
        apiKey: string
        api: string
        displayName?: string
        icon?: string
        meta?: ProviderMeta
        models: {
          id: string
          name: string
          input: ('text' | 'tts')[]
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
          contextWindow?: number
          maxTokens?: number
          url?: string
        }[]
      },
    ) =>
      backendPost<{ ok: true; provider: unknown } | { error: string }>(
        `/api/v1/providers?name=${encodeURIComponent(name)}`,
        body,
      ),
  )
  h(
    'providers:update',
    (
      name: string,
      body: {
        baseUrl: string
        apiKey: string
        api: string
        displayName?: string
        icon?: string
        meta?: ProviderMeta
        models: {
          id: string
          name: string
          input: ('text' | 'tts')[]
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
          contextWindow?: number
          maxTokens?: number
          url?: string
        }[]
      },
    ) =>
      backendPut<{ ok: true; provider: unknown } | { error: string }>(
        `/api/v1/providers/${encodeURIComponent(name)}`,
        body,
      ),
  )
  // Per-provider usage query + configuration. The envelope is returned whole so
  // the row shows the backend's own message: a query the provider answered is a
  // 200 even when `success` is false, and only transport failures are non-2xx.


  // Toggle a skill's enabled state. Persisted in the skill's own SKILL.md
  // frontmatter (dsh's `disable-model-invocation`) by the backend; the route
  // emits skill:enabled-changed so other open settings windows refresh.
  // Idempotent.
  // SkillDetailModal reads the full InstalledSkill (body, parsed
  // frontmatter, install path, timestamp) here. Returns 404 on unknown names.
  // Effective skill install sources (enabled built-ins + custom). Powers the
  // search-results badge row + the manage-sources modal's skill section.
  // Pre-install preview — the hub skill's files + parsed SKILL.md, no disk
  // writes. Passes the hit's registryId so the right source adapter resolves.

  // Toggle a MCP server's enabled state. Disabled = the backend disconnects
  // the stdio process and drops its tools from the live pool. The route
  // emits mcp:enabled-changed so other open settings windows refresh.
  // Config-sourced servers (config.json mcpServers) are 403.
  // Force the backend to re-probe every MCP server and refresh the
  // in-memory status cache. Slow path; only call when the user explicitly
  // asks (the panel auto-triggers this once on first mount and after add/remove).

  // Usage — aggregate time-series + heatmap for the 用量 panel. Optional
  // `session` scopes the aggregation to one session's checkpoint data;
  // per-day / 7×24 buckets are computed on the backend so the renderer only draws.
  h(
    'usage:requestLogs',
    (body?: {
      page?: number
      pageSize?: number
      startDate?: number
      endDate?: number
      statusCode?: number
      session?: string
    }) => {
      const params = new URLSearchParams()
      if (body?.page != null) params.set('page', String(body.page))
      if (body?.pageSize != null) params.set('pageSize', String(body.pageSize))
      if (body?.startDate != null) params.set('startDate', String(body.startDate))
      if (body?.endDate != null) params.set('endDate', String(body.endDate))
      if (body?.statusCode != null) params.set('statusCode', String(body.statusCode))
      if (body?.session != null) params.set('session', body.session)
      const qs = params.toString()
      return backendGet<unknown>(`/api/v1/usage/request-logs${qs ? `?${qs}` : ''}`)
    },
  )
  h(
    'mcp:add',
    (
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; type?: 'http' | 'sse'; headers?: Record<string, string>; auth?: 'oauth' },
    ) =>
      backendPost<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string }>('/api/v1/mcp', body),
  )
  h(
    'mcp:update',
    (
      id: string,
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; type?: 'http' | 'sse'; headers?: Record<string, string>; auth?: 'oauth' },
    ) =>
      backendPut<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string }>(
        `/api/v1/mcp/${id}`,
        body,
      ),
  )
  // Start the backend's OAuth flow for a parked server. The flow waits on a
  // browser callback for minutes, so the backend answers 202 right away — the
  // panel re-reads the list until the server stops reporting needsAuth.
  // Reachability probe for an unsaved remote endpoint (standalone
  // pre-flight; the add modal verifies inside the save handshake).
  // Reachability probe for an unsaved remote endpoint. Own fetch instead of
  // backendPost: the probe verdict (ok/error/needsAuth) IS the payload — the
  // BackendResult envelope would flatten it and drop the needsAuth class,
  // and the route answers 502 exactly when the verdict is interesting.
  // Registry search for MCP — aggregates the official MCP registry (plus any
  // custom mcp sources). Each hit carries a resolved `spec` so the frontend
  // installs it with one tap by calling mcp:add. The first search warms a
  // process-lifetime index on the backend; subsequent searches are instant.
  // Effective MCP install sources, for the badge row + manage modal.
  // Pre-install preview — registry entry detail (or built-in catalog row)
  // with the resolved spec, no writes. Install still goes through mcp:add.

  // Unified source management — reads/writes user overrides in
  // ~/.lucky/registries.json. One surface lists + toggles built-ins and
  // adds/removes custom sources across both skill and mcp kinds; the per-kind
  // /sources endpoints above derive from the same file.
  // Adapter-catalog-aware read — returns the raw envelope (sources + adapters)
  // so the caller can tell "backend down" from "no sources".

  // ── Agents IPC ── proxies to backend /api/v1/agents. The renderer
  //    talks to main (single boundary), main talks to the backend.
  //    Lets the settings window CRUD agents and route @mentions without
  //    the renderer needing direct network access (CSP friendly).
  h(
    'agents:create',
    async (body: { name: string; description?: string; persona?: string; model?: string; parentName?: string }) =>
      backendPost<{ ok: true; name: string }>('/api/v1/agents', body),
  )
  h(
    'agents:sendMessage',
    async (name: string, body: { prompt: string; mode?: 'default' | 'plan' | 'accept-edits' | 'bypass-permissions' }) =>
      backendPost<{ ok: boolean; agent: string; text: string }>(
        `/api/v1/agents/${encodeURIComponent(name)}/messages`,
        body,
      ),
  )


  // ── Pet window lifecycle ── each agent can have its own pet window
  //    on the desktop. The "main" agent always has one (created on app
  //    startup). Other agents get one on demand via pet:open. Closing
  //    hides the window so the agent keeps existing — pet:close + the
  //    settings toggle is the explicit way to retire it.

  // Pin the SENDER's window above everything (true) or surface it back into
  // the taskbar / Alt+Tab order (false). Each window toggles its own frame —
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
  // Move the SENDER's window by a relative delta — so the pet and every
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
  // Close the SENDER's window — app quit follows window-all-closed below for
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
  // Each acts on the SENDER's own window so the agents panel — and any other
  // frameless standard window — drives its own frame. The preload exposes these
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

  // ── Cross-window chat mirror (pet → agents) ────────────────────
  // The pet window is the sole legitimate subscriber for its turn (it owns
  // the POST /api/v1/chat stream). It forwards each streamed event here so
  // the agents window can display the same turn live in whichever row matches
  // the pet's active session — without a second backend run (the SSE route is
  // strictly per-request, so two subscribers would double-charge the turn).
  // Fire-and-forget `send` (no ack); unicast to the agents
  // window only and drop silently when it isn't open — the agents window
  // reloads the full turn from history next time it opens the session.
  ipcMain.on('chat:forward-chunk', (e, payload?: { sessionId: string; event: unknown }) => {
    if (!payload || typeof payload.sessionId !== 'string') return
    // Bidirectional display mirror: whichever window owns a turn forwards its
    // frames; main relays to every OTHER window (agents window + pet windows)
    // so the same turn paints everywhere without a second backend run. The
    // sender is excluded so a window never receives its own frames back.
    const sender = e.sender
    const agents = getWindow('agents')
    if (agents && !agents.isDestroyed() && agents.webContents !== sender) {
      agents.webContents.send('chat:mirror-chunk', payload)
    }
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents !== sender) {
      mainWindow.webContents.send('chat:mirror-chunk', payload)
    }
  })

  // ── Bubble overlay bridge ───────────────────────────────────────
  // The pet window is the source of truth for chat — it pushes the
  // render-ready bubble list + head anchor, main forwards to the overlay.
  // Anchor arrives in PET client coords; main translates into overlay coords
  // (see sendBubbleAnchor) so the overlay needs no screen knowledge.
  h('bubble:push-messages', (bubbles: unknown) => {
    lastBubbles = bubbles
    // Create overlay immediately on first push (even if empty) so it's ready
    // to receive bubbles when AI responses arrive.
    createBubbleOverlay()

    // Show only while there are bubbles to paint.
    if (Array.isArray(bubbles) && bubbles.length > 0) {
      bubbleVis.show()
    }
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) {
      bubbleOverlayWin.webContents.send('bubble:messages', bubbles)
    }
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
  h('bubble:notify-ai-end', () => {
    // Fan out to the bubble overlay so every bubble — newest included —
    // starts its destroy countdown now.
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) {
      bubbleOverlayWin.webContents.send('bubble:ai-end')
    }
    return true
  })
  h('bubble:empty', () => {
    // Overlay → main: its stack is empty (every bubble was destroyed), so
    // there is nothing left to paint — drop the window.
    bubbleVis.hide()
    return true
  })
  h('bubble:ready', () => {
    // Overlay → main: it has mounted and registered its listeners. Replay any
    // content that streamed in during the lazy load + the head anchor now, so
    // the delivery lands on a listening renderer. did-finish-load fired too
    // early (before the effect that registers the listeners), which is why a
    // first-reply bubble used to vanish or park at screen-center.
    if (!bubbleOverlayWin || bubbleOverlayWin.isDestroyed()) return true
    if (lastBubbles !== null) bubbleOverlayWin.webContents.send('bubble:messages', lastBubbles)
    sendBubbleAnchor()
    return true
  })
  // ── Voice dictation (offline Whisper via sherpa-onnx) ──────────────
  // The pet window owns the mic + AudioWorklet and streams 16 kHz mono PCM
  // here; the recognizer (@lucky/stt, reached through ./stt.ts) accumulates it and decodes on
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
    // Always start a fresh download — the partial on disk will be picked up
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

  // Flyouts / ask / approval windows don't own the StageController
  // (it lives in the pet window). Let them ask main to broadcast a
  // playMotion / setExpression to every renderer; the pet window's
  // activeStage consumer picks it up and fires the action.
  // Global hotkey registration (VTube Studio parity) — the renderer
  // pushes the active global-scope bindings on every settings change;
  // main unregisters the previous set then registers the new one via
  // Electron's `globalShortcut`. Each fire routes through the pet
  // window so the model reacts identically to window-scoped binds.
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
    const petWin = (): BrowserWindow | null => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed() && (w.title === 'Lucky Live2D' || w.title.startsWith('Lucky · @'))) return w
      }
      return null
    }
    for (const b of raw) {
      const key = (b as { key?: unknown }).key
      if (typeof key !== 'string' || !key) continue
      try {
        const ok = globalShortcut.register(key, () => {
          const win = petWin()
          if (!win || win.isDestroyed()) return
          win.webContents.send('live2d:dispatch', b)
        })
        if (ok) registeredHotkeys.set(key, true)
      } catch {
        /* invalid accelerator — skip */
      }
    }
  })
  ipcMain.handle('live2d:dispatch', (_e, payload: unknown) => {
    const p = payload as {
      kind?: string
      name?: string
      index?: number
      file?: string
      mode?: 'replace' | 'stack'
    } | null
    if (!p || typeof p.kind !== 'string') return false
    const safe = (typeof p.name === 'string' ? p.name : '').slice(0, 128)
    const safePayload: { kind: string; name: string; index?: number; file?: string; mode?: 'replace' | 'stack' } = {
      kind: p.kind,
      name: safe,
    }
    if (p.kind !== 'motion' && !safe) return false
    if (Number.isInteger(p.index) && (p.index as number) >= 0) safePayload.index = p.index
    if (typeof p.file === 'string' && p.file.length > 0) safePayload.file = p.file.slice(0, 256)
    if (p.mode === 'stack' || p.mode === 'replace') safePayload.mode = p.mode
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('live2d:dispatch', safePayload)
    }
    return true
  })
  // Push live model vocabulary to every window. The pet renderer calls
  // this whenever the loaded model changes; any open flyout listens on
  // `live2d:model-info` and re-renders. This avoids the race where the
  // action panel snapshots an empty list because the model hadn't
  // finished loading when the flyout was opened.
  ipcMain.on('live2d:publish-model', (e, payload: unknown) => {
    const p = payload as { motions?: unknown; expressions?: unknown; parts?: unknown } | null
    if (!p) return
    const motions = Array.isArray(p.motions)
      ? (p.motions as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 256)
      : []
    const expressions = Array.isArray(p.expressions)
      ? (p.expressions as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 512)
      : []
    const parts = Array.isArray(p.parts) ? p.parts : []
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents.id !== e.sender.id) {
        w.webContents.send('live2d:model-info', { motions, expressions, parts })
      }
    }
  })
  // Flyout requests fresh data — every window that publishes model
  // info must answer. Pet window is the only owner; ask it via a
  // targeted request so a freshly-opened flyout doesn't have to wait
  // for the next persona switch to get its first paint.
  ipcMain.on('live2d:request-model-info', (e) => {
    const sender = e.sender
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents.id !== sender.id) {
        // Pet renderer hears the request and re-publishes.
        w.webContents.send('live2d:request-model-info')
      }
    }
  })
}

if (process.env.ELECTRON_RENDERER_URL) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'
}

/** Register the OS windows installed client plugins declare. Non-fatal: an
 *  unanswered manifest just means no plugin windows this launch. Presets are
 *  registered dynamically — the static preset table stays hand-authored. */
async function registerPluginWindows(): Promise<void> {
  try {
    const res = await fetch(`${settings.apiBaseUrl}/api/v1/client-plugins`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as ClientPluginManifest
    for (const row of Array.isArray(body.plugins) ? body.plugins : []) {
      for (const w of row.windows ?? []) {
        // A plugin must not shadow a core window registered below.
        if (Object.hasOwn(WINDOW_PRESETS, w.id)) {
          log.warn(`client plugin ${row.id}: window ${w.id} collides with a core preset — skipped`)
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
  .then(async () => {
    log.info('whenReady entered')

    // ── Content-Security-Policy ─────────────────────────────────────
    // Lucky's own documents only: every window shares the default session, and
    // the agents view shows the dsh host's page, which carries an inline boot
    // script and needs eval — a lucky CSP over that foreign document blanks the
    // whole surface in a packaged run. Must run before any window is created so
    // the first load already carries the header.
    const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
    const csp = [
      "default-src 'self'",
      isDev
        ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:" // Vite HMR needs eval; blob: for plugin bundles
        : "script-src 'self' blob:", // plugin bundles load as Blob modules
      "style-src 'self' 'unsafe-inline'", // React inline styles + PIXI
      // The model's textures and the persona avatars come from the backend,
      // which is a different origin from the app scheme's document. Custom
      // provider icons may be data URLs or a pasted https image.
      `img-src 'self' data: blob: https: ${settings.apiBaseUrl}`,
      "font-src 'self' data:",
      `media-src 'self' data: blob: ${settings.apiBaseUrl}`,
      // Both loopback spellings: the backend now announces `127.0.0.1`, an
      // install upgrading from the `localhost` era still has that one stored,
      // and the two are different origins to the CSP.
      "connect-src 'self' data: blob: ws: http://localhost:* http://127.0.0.1:* " + settings.apiBaseUrl,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-src 'self'",
    ].join('; ')

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (!ownsDocument(details.url)) {
        callback({ responseHeaders: details.responseHeaders })
        return
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
        },
      })
    })

    // The backend comes up before any window does: an install shape that owns
    // its backend must not paint a UI against nothing. A backend already
    // serving this address (a user-run `lucky serve`, or `pnpm dev`'s server)
    // is adopted rather than duplicated. A spawned backend reports readiness
    // over its IPC channel; an adopted or external one is polled.
    await startBundledBackend(settings.apiBaseUrl)
    await registerPluginWindows()
    // The desktop's remembered session is restored as the backend's active
    // one. That flag is the single authority every window follows, but it is
    // in-memory and starts empty — nothing replayed this file's copy, so a
    // fresh boot left every window on the session list's first row instead of
    // the one the operator bound. Bind is the one move that sets it.
    if (settings.sessionId) {
      for (let attempt = 0; ; attempt++) {
        const done = async (): Promise<boolean> => {
          try {
            const res = await fetch(
              `${settings.apiBaseUrl}/api/v1/sessions/${encodeURIComponent(settings.sessionId)}/bind`,
              { method: 'POST' },
            )
            if (res.ok) return true
            // A 404 is the store not answering yet — the log read is
            // file-based, so a retry rides out the boot race.
            log.warn(`restoring session ${settings.sessionId}: HTTP ${res.status}`)
            return false
          } catch (e) {
            log.warn(`restoring session ${settings.sessionId}: ${e instanceof Error ? e.message : String(e)}`)
            return false
          }
        }
        if (await done() || attempt >= 4) break
        await new Promise((resolve) => { setTimeout(resolve, 2000) })
      }
    }
    // Hide the OS-drawn application menu — Electron's default on Windows puts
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
    // Starts with a placeholder page while polling for dsh readiness.
    registerWindow('agents', (preset, opts) => {
      const win = buildStandardWindow('agents', preset, opts)
      // Kick off dsh readiness polling + load
      setupAgentsWindow(win, settings.apiBaseUrl)
      return win
    })

    createWindow()
    registerIpc()
    registerDshOpenSession()
    registerFlyoutIpc(() => mainWindow)
    registerAskIpc(() => mainWindow)
    registerApprovalIpc()
    // The always-present way back: the pet has no taskbar button and the
    // console/agents windows hide on close.
    setupTray(ICON_PATH, {
      showPet: () => {
        const w = mainWindow
        if (!w || w.isDestroyed()) return
        if (w.isMinimized()) w.restore()
        if (!w.isVisible()) w.show()
        if (settings.alwaysOnTop) keepTopmost(w)
        else recompose(w)
        w.focus()
      },
      openConsole: () => { openWindow('console') },
      openAgents: () => { openWindow('agents') },
      quit: () => { app.quit() },
    })
    log.info(`lucky-live2d started, sessionId=${settings.sessionId}, apiBaseUrl=${settings.apiBaseUrl}`)
    // Warm up the heavy settings + agents windows in the background: each is
    // its own renderer process, so a first open would otherwise pay the full
    // chunk-load + React mount cost. Pre-creating them hidden means the first
    // open is just a show(). Staggered + delayed so the pet window boots first
    // and the two renderers don't compete for CPU/disk at the same instant.
    setTimeout(() => warmupWindow('console'), 2000)
    setTimeout(() => warmupWindow('agents'), 2800)

    // Auto-update last: a packaged app checks the feed once the windows are up,
    // downloads in the background, and the next quit installs it through the
    // coordinator's gated handoff. A source run has no feed and no prepared
    // package, so the loop never starts.
    if (autoUpdateAvailable()) {
      stopAutoUpdate = startAutoUpdate()
      log.info('auto-update armed')
    }
  })
  .catch((e: unknown) => {
    // The cause, always: this is the only account of a boot that died before a
    // window existed, and "app init failed" on its own left the operator —
    // and the log — with nothing to act on.
    log.error({ err: e }, 'app init failed')
  })

/** Guards the quit handoff: `quitHandoff` holds a second quit request off
 *  while the teardown runs, `quitAllowed` opens the gate once the backend is
 *  down or the installer has taken the quit. */
let quitHandoff = false
let quitAllowed = false
app.on('before-quit', (e) => {
  // Let hideOnClose windows die instead of re-hiding — without this a hidden
  // console/agents window would keep the process alive and the app would hang.
  markAppQuitting()
  if (quitAllowed) return
  e.preventDefault()
  if (quitHandoff) return
  quitHandoff = true
  void (async () => {
    // What quitting now interrupts, as a log fact: dsh answers the same
    // question for its quit-confirmation dialog, which this shell does not have.
    const host = backendHost()
    if (host !== undefined) {
      try {
        const inspection = await host.inspectQuit()
        log.info(`quit inspection: activeTasks=${String(inspection.activeTasks)} scheduledTasks=${String(inspection.scheduledTasks)}`)
      } catch (error) {
        log.warn(`quit inspection unavailable: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    // A staged update rides this quit through the coordinator's own handoff: it
    // locks request admission and stops the backend gracefully first, and
    // refuses installation when that stop was not clean — the update then waits
    // for the next quit rather than racing a host that may still be writing.
    const version = preparedUpdateVersion()
    if (version !== undefined) {
      const state = await installPreparedUpdate(version).catch((error: unknown) => {
        log.warn(`update install failed: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      if (state?.phase === 'installing') {
        // quitAndInstall owns the quit from here: silent install, and the app
        // stays closed — the user asked to quit, so it is not relaunched.
        stopAutoUpdate?.()
        quitAllowed = true
        app.quit()
        return
      }
      log.warn('update not installed this quit — quitting without it')
    }
    // The backend gets a chance to put itself away FIRST: its embedded dsh host
    // binds a port of its own, and a killed process leaves it held for the next
    // launch. Deferred once — the quit is re-issued after it settles.
    await stopBundledBackend()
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

app.on('will-quit', () => { disposeTray() })

// Links render as target="_blank", which Electron's default turns into a
// popup BrowserWindow. Route every webContents' window.open (including the
// agents window's dsh app) to the OS browser instead; anything not http(s)
// is dropped rather than handed to the shell. The DevTools shortcut installs
// here too, so every surface — every window, and the child WebContentsViews
// that own the focus inside one — answers F12.
app.on('web-contents-created', (_e, wc) => {
  hookDevtoolsShortcut(wc)
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
})

// Any helper process dying (GPU, utility, renderer without a window hook)
// — paired with render-process-gone for the invisible-window forensics.
app.on('child-process-gone', (_e, details) => {
  if (isAppQuitting()) return
  log.warn(`child-process-gone (${details.type}): ${details.reason} exitCode=${details.exitCode}`)
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
