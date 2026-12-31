// Generic OS-window registry. Any module can `registerWindow(name, factory)`
// and any IPC handler / call site can `openWindow(name)` to create-or-focus
// the corresponding BrowserWindow. Centralizing here means: (1) one place
// to enforce "no duplicate windows" semantics, (2) one IPC channel per
// window name, (3) shared chrome / preload / loadURL behavior.
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { BrowserWindow, nativeTheme, screen } from 'electron'
import { WINDOW_PRESETS, chromeFor, windowBackgroundColor, type WindowPreset } from './window-options.js'
import { appUrl } from './web-document.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('window-registry')

// Resolved once per process - the preload script path is stable across the
// app's lifetime, so re-resolving on every BrowserWindow construction is
// wasted sync I/O.
let _cachedPreload: string | null = null
export function findPreloadScript(): string {
  if (_cachedPreload !== null) return _cachedPreload
  // Sibling of the built main, the way dsh's shell resolves its preloads: both
  // artifacts land in `lib/` as flat files, so the path is a relative URL
  // rather than a directory scan.
  const path = fileURLToPath(new URL('./preload.cjs', import.meta.url))
  if (!existsSync(path)) log.warn(`preload script missing: ${path}`)
  else log.info(`preload script: ${path}`)
  _cachedPreload = path
  return _cachedPreload
}

// True once the app has begun quitting (before-quit). hideOnClose windows
// read this to decide between hide() (stay alive for reuse) and a real
// destroy (so the app can exit). Set by index.ts from app.before-quit.
let appIsQuitting = false
export function markAppQuitting(): void {
  appIsQuitting = true
}

/** Whether the app has begun quitting — the process-death reporters read this,
 *  since helpers dying on the way out is the quit itself, not a finding. */
export function isAppQuitting(): boolean {
  return appIsQuitting
}

const windows = new Map<string, BrowserWindow>()

/** Opaque windows only: a transparent window (the Live2D pet) has no OS
 *  background to paint, and touching its background forces a full repaint. */
const opaqueWindows = new WeakSet<BrowserWindow>()
let appliedBackground = ''
/** Keep every opaque standard window's OS background on the active theme. */
export function syncWindowBackgrounds(): void {
  const color = windowBackgroundColor()
  if (color === appliedBackground) return
  appliedBackground = color
  for (const win of windows.values()) {
    if (!win.isDestroyed() && opaqueWindows.has(win)) win.setBackgroundColor(color)
  }
}
nativeTheme.on('updated', syncWindowBackgrounds)
const factories = new Map<string, WindowFactory>()
// Plugin-declared presets, registered at runtime from the backend manifest —
// kept out of the static WINDOW_PRESETS table.
const dynamicPresets = new Map<string, WindowPreset>()

/** Register a preset that is not part of the static table (a plugin window). */
export function registerDynamicPreset(name: string, preset: WindowPreset): void {
  dynamicPresets.set(name, preset)
}

function presetFor(name: string): WindowPreset | undefined {
  return Object.hasOwn(WINDOW_PRESETS, name) ? WINDOW_PRESETS[name] : dynamicPresets.get(name)
}

/** Per-open overrides. `alwaysOnTop` is the only one today but the
 *  shape is here so future "open this window with X tweak" needs
 *  don't add a new IPC channel. */
export interface OpenOptions {
  alwaysOnTop?: boolean | 'modal-panel'
  /** Keep the window hidden after ready-to-show; the caller reveals it
   *  when its content is ready. Currently unused — approval opens at the
   *  preset size and grows via approval:resize. */
  hidden?: boolean
}

export type WindowFactory = (preset: WindowPreset, opts: OpenOptions) => BrowserWindow

// Register a window factory by name. The factory receives the resolved
// preset (size + title) plus per-open options and returns a fully
// constructed BrowserWindow. Idempotent: a second `registerWindow`
// for the same name is ignored.
export function registerWindow(name: string, factory: WindowFactory): void {
  if (factories.has(name)) {
    log.warn(`re-registering ${name} ignored`)
    return
  }
  factories.set(name, factory)
}

// Open (or focus) a registered window by name. Returns true if the
// window now exists. Throws if the name is unknown — caller should
// validate. Per-open `alwaysOnTop` overrides the preset default; pass
// `false` to explicitly demote a preset that would otherwise be on top.
export function openWindow(name: string, opts: OpenOptions = {}): boolean {
  const existing = windows.get(name)
  if (existing && !existing.isDestroyed()) {
    // A hideOnClose window is alive but hidden — reveal it, not just focus
    // (focus on an invisible window reads as "did nothing").
    if (!existing.isVisible()) existing.show()
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    return true
  }
  const factory = factories.get(name)
  if (!factory) {
    log.error(`openWindow: unknown name=${name}`)
    return false
  }
  const preset = presetFor(name)
  if (!preset) {
    log.error(`openWindow: no preset for name=${name}`)
    return false
  }
  const win = factory(preset, opts)
  windows.set(name, win)
  win.on('closed', () => {
    if (windows.get(name) === win) windows.delete(name)
  })
  return true
}

/** Pre-create a window hidden so its renderer boots and React mounts in the
 *  background; the first openWindow() then just shows it (instant first
 *  open). Used for the heavy settings/agents windows whose first open would
 *  otherwise pay the full chunk-load + mount cost. Idempotent - skips if the
 *  window already exists. */
export function warmupWindow(name: string): boolean {
  const existing = windows.get(name)
  if (existing && !existing.isDestroyed()) return false
  const factory = factories.get(name)
  const preset = presetFor(name)
  if (!factory || !preset) {
    log.warn(`warmupWindow: unknown name=${name}`)
    return false
  }
  const win = factory(preset, { hidden: true })
  windows.set(name, win)
  win.on('closed', () => {
    if (windows.get(name) === win) windows.delete(name)
  })
  log.info(`warmed up ${name} (hidden)`)
  return true
}

/** Read-only access to the currently-registered window by name, or null
 *  if the window hasn't been opened yet / has been closed. Use for
 *  callers (e.g. the ask module) that need to drive the window
 *  without the focus side-effect of `openWindow`. */
export function getWindow(name: string): BrowserWindow | null {
  const w = windows.get(name)
  return w && !w.isDestroyed() ? w : null
}

/** Visibility snapshot of every live registered window, keyed by preset name. */
export function visibleWindowStates(): Record<string, boolean> {
  const states: Record<string, boolean> = {}
  for (const [name, win] of windows) {
    if (!win.isDestroyed()) states[name] = win.isVisible() && !win.isMinimized()
  }
  return states
}

// Build a standard OS window with the given preset + the live2d renderer
// at ?window=<name>. The chrome is resolved from the preset via
// chromeFor() — every window matches the pet's look by default. Custom
// overrides (extra webPreferences, custom loadURL, etc.) should happen
// INSIDE the factory, not by forking this helper.
//
// `alwaysOnTop` is the per-open override layered on top of the preset
// default. Resolution order:
//   1. per-open `opts.alwaysOnTop` (caller's choice — wins)
//   2. preset.alwaysOnTop        (the window's nature)
//   3. undefined / false          (regular window, NOT on top)
export function buildStandardWindow(name: string, preset: WindowPreset, opts: OpenOptions = {}): BrowserWindow {
  const chrome = chromeFor(preset)
  // The display the user is actually on (cursor point) — size + centering
  // track the screen they're using, not the primary.
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { width: sw, height: sh } = workArea
  let width = preset.width
  let height = preset.height
  if (preset.workAreaFraction != null) {
    // Scale with the display, clamped into the preset's design range.
    width = Math.round(sw * preset.workAreaFraction)
    height = Math.round(sh * preset.workAreaFraction)
    if (preset.maxWidth != null) width = Math.min(width, preset.maxWidth)
    if (preset.maxHeight != null) height = Math.min(height, preset.maxHeight)
    width = Math.max(width, preset.minWidth ?? preset.width)
    height = Math.max(height, preset.minHeight ?? preset.height)
  }
  const win = new BrowserWindow({
    width,
    height,
    // Resize minima — fall back to the initial size when the preset
    // doesn't declare its own. Keeps the window above 0×0 (which
    // Electron rejects) and at or above the design size for presets
    // that have one (so the layout doesn't squash to nothing).
    minWidth: preset.minWidth ?? preset.width,
    minHeight: preset.minHeight ?? preset.height,
    x: Math.max(0, Math.round((sw - width) / 2)),
    y: Math.max(0, Math.round((sh - height) / 2)),
    title: preset.title,
    ...chrome,
    // Windows resizable standard windows keep the native OS frame with the
    // title bar hidden: the renderer still draws the same title bar and
    // buttons, while DWM paints resize borders instead of exposing black
    // strips while the renderer catches up.
    ...(process.platform === 'win32' && chrome.transparent !== true && chrome.resizable === true
      ? { frame: true, titleBarStyle: 'hidden' as const }
      : {}),
    ...(chrome.transparent === true ? {} : { backgroundColor: windowBackgroundColor() }),
    webPreferences: {
      ...(chrome.webPreferences ?? {}),
      preload: findPreloadScript(),
    },
  })
  if (chrome.transparent !== true) opaqueWindows.add(win)
  // Per-open alwaysOnTop layered on top of the preset. `false` is
  // explicit "demote" — only the caller can do that, the preset
  // alone never demotes (so adding a `true` preset is sticky).
  const aot = opts.alwaysOnTop !== undefined ? opts.alwaysOnTop : preset.alwaysOnTop
  if (aot) win.setAlwaysOnTop(aot === 'modal-panel' ? true : aot, typeof aot === 'string' ? aot : undefined)
  // The chrome sets show:false so the window doesn't flash blank
  // before the renderer paints; reveal it only once it has actually
  // drawn. Without this hook the window is constructed but never
  // becomes visible — `openWindow` would then find it already
  // "exists" and only focus() the hidden window.
  win.once('ready-to-show', () => {
    if (opts.hidden) return // revealed by the caller once content is ready
    win.show()
    win.focus()
  })
  // A preset with a dedicated entry (ask.html / approval.html) loads that
  // document; the rest share index.html and are picked apart by `?window=`.
  // The title rides the document URL so the shared window frame and the
  // document title show this window's own declared title, not the app default.
  const url = preset.entryHtml
    ? appUrl(preset.title ? { title: preset.title } : {}, preset.entryHtml)
    : appUrl({ window: name, title: preset.title })
  void win.loadURL(url)
  log.info(`${name}: ${url}`)
  // DevTools is the main process's, not this registry's: `web-contents-created`
  // installs the shortcut on every webContents, so a window built here — and
  // any child view attached to it — needs nothing.
  // hideOnClose windows stay alive (hidden) for instant reopen — the
  // loaded React state survives. Only during a real app quit do we let the
  // close proceed (so hidden windows don't trap the exit); otherwise a
  // hideOnClose close is intercepted and turned into a hide().
  if (preset.hideOnClose) {
    win.on('close', (e) => {
      if (!appIsQuitting) {
        e.preventDefault()
        win.hide()
        return
      }
      try {
        const wc = win.webContents
        if (!wc.isDestroyed()) wc.close()
      } catch {
        /* already tearing down */
      }
    })
  } else {
    // Closing must destroy outright and free the renderer process now — a
    // secondary window never lingers hidden. The renderer may otherwise stay
    // alive behind the closing window (holding ECharts/CodeMirror/Shiki it
    // lazy-loaded), which reads as "close did nothing" and keeps burning
    // CPU/GPU. Force webContents down on close so the process is reclaimed
    // synchronously with the click.
    win.on('close', () => {
      try {
        const wc = win.webContents
        if (!wc.isDestroyed()) wc.close()
      } catch {
        /* already tearing down */
      }
    })
  }
  // Emit maximize/restore transitions back to this window so the upstream-clone
  // titlebar's WindowControls icon (maximize ↔ restore) stays in sync with the
  // OS frame. Both hooks fire on the actual transition, so the renderer's
  // 'window:maximized-changed' listener always observes the post-state.
  const emitMaximized = (): void => {
    if (win.isDestroyed()) return
    win.webContents.send('window:maximized-changed', { is_maximized: win.isMaximized() })
  }
  win.on('maximize', emitMaximized)
  win.on('unmaximize', emitMaximized)
  win.on('resize', () => {
    if (!win.isDestroyed()) win.webContents.invalidate()
  })
  return win
}
