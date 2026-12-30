import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { faviconPath } from '@lucky/assets'
import { nativeImage, nativeTheme, type BrowserWindowConstructorOptions } from 'electron'
import { WINDOW_DEFAULTS as W } from '@lucky/contracts/app-config.js'
import { ASK_DEFAULTS } from '@lucky/contracts/ask-config.js'
import { APPROVAL_DEFAULTS } from '@lucky/contracts/approval-config.js'

/** Window icon path. A real .ico (not .png) so Windows renders crisp taskbar
 *  + Alt+Tab thumbnails at every size. The shared assets package owns the
 *  file; the packer copies it beside the app for the packaged tree. */
function resolveIcon(): string {
  const candidates = [
    // Packaged: electron-builder extraResources copy of the package's file
    join(process.resourcesPath, 'favicon.ico'),
    // Dev: straight from the package
    faviconPath,
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return candidates[0]
}
export const ICON_PATH = resolveIcon()
const ICON_IMAGE = nativeImage.createFromPath(ICON_PATH)

/** Opaque window fill matching the active theme, used until the renderer
 *  paints and on every native theme update so a resize never exposes the
 *  opposite-scheme window background. */
export const WINDOW_BACKGROUND_LIGHT = '#f8fafd'
export const WINDOW_BACKGROUND_DARK = '#101418'

export function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND_DARK : WINDOW_BACKGROUND_LIGHT
}

// Pet window chrome — the small transparent floating window the live2d
// character lives in. Fixed size, no OS chrome (no title bar, no menu),
// always on top, no taskbar entry.
export const PET_CHROME = {
  icon: ICON_IMAGE.isEmpty() ? ICON_PATH : ICON_IMAGE,
  width: W.defaultWidth,
  height: W.defaultHeight,
  minWidth: W.defaultWidth,
  minHeight: W.defaultHeight,
  maxWidth: W.defaultWidth,
  maxHeight: W.defaultHeight,
  transparent: true,
  frame: false,
  alwaysOnTop: true,
  resizable: false,
  minimizable: false,
  maximizable: false,
  skipTaskbar: true,
  hasShadow: false,
  // No WS_THICKFRAME: the pet has no resize edge or shadow anyway, and
  // leaving thickFrame on makes Windows replay its native hidden→shown fade
  // when the tray row reveals the window (each recomposition looked like a
  // second pop). With it off the window appears once, already composed.
  thickFrame: false,
  show: false,
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // The fullscreen bubble overlay sits above the pet and would trip
    // Chromium's occlusion tracker into throttling the pet's rAF loop
    // (the bubble-update push pipeline) to ~1Hz. Keep it unthrottled.
    backgroundThrottling: false,
    // upstream parity: the preview panel's HTMLRenderer renders HTML via an
    // Electron <webview> tag (file:// src keeps the page's real origin).
    webviewTag: true,
  },
} satisfies Partial<BrowserWindowConstructorOptions>

// Legacy export kept for compatibility (was WINDOW_DEFAULTS). The pet
// factory below uses PET_CHROME directly; this export is here so other
// modules that import WINDOW_DEFAULTS still get the pet defaults.
export const WINDOW_DEFAULTS = {
  icon: ICON_IMAGE.isEmpty() ? ICON_PATH : ICON_IMAGE,
  width: PET_CHROME.width,
  height: PET_CHROME.height,
  minWidth: PET_CHROME.minWidth,
  minHeight: PET_CHROME.minHeight,
  maxWidth: PET_CHROME.maxWidth,
  maxHeight: PET_CHROME.maxHeight,
  transparent: PET_CHROME.transparent,
  frame: PET_CHROME.frame,
  alwaysOnTop: PET_CHROME.alwaysOnTop,
  resizable: PET_CHROME.resizable,
  minimizable: PET_CHROME.minimizable,
  maximizable: PET_CHROME.maximizable,
  skipTaskbar: PET_CHROME.skipTaskbar,
  hasShadow: PET_CHROME.hasShadow,
  thickFrame: PET_CHROME.thickFrame,
  show: PET_CHROME.show,
  webPreferences: PET_CHROME.webPreferences,
} satisfies Omit<BrowserWindowConstructorOptions, 'x' | 'y' | 'preload'>

// "Same as live2d" chrome — every secondary window should match the pet's
// visual language (frameless, no resize, no minimize/maximize) BUT must
// NOT inherit `alwaysOnTop` / `skipTaskbar` from the pet: a settings window
// that is alwaysOnTop would permanently cover the pet.
//
// The window is OPAQUE (`transparent: false`) and edge-to-edge — the OS
// has no margin around the content area, and the user does not see
// through to the desktop. The visible card is painted by the renderer
// (`.window-shell` background + CSS border-radius); the OS only draws
// the native drop shadow (`hasShadow: true`). Win11 does not natively
// round frameless HWNDs, so the rounded corner comes from the element
// — Win11-native round would need a DWM `DWMWA_WINDOW_CORNER_PREFERENCE`
// call via FFI, out of scope here.
export const LIVE2D_CHROME: Partial<BrowserWindowConstructorOptions> = {
  icon: ICON_IMAGE.isEmpty() ? ICON_PATH : ICON_IMAGE,
  transparent: false,
  // Match the surface RGB so the OS-drawn bg doesn't flash a different
  // color before the HTML paints on cold start.
  backgroundColor: WINDOW_BACKGROUND_LIGHT,
  frame: false,
  alwaysOnTop: false,
  resizable: false,
  minimizable: false,
  maximizable: false,
  skipTaskbar: false,
  hasShadow: true,
  show: false,
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // Default backgroundThrottling: hidden windows (hideOnClose prewarm)
    // pause rAF and throttle timers, keeping idle occupancy near zero. The
    // approval window fits itself after show (never while hidden), so the
    // throttling never stalls its resize.
  },
}

// Window presets: name → (size, title, chrome). Add a new entry here to
// add a new OS window — no other code needs to change besides the
// renderer's `?window=<name>` branch and a `registerWindow(...)` call.
export interface WindowPreset {
  width: number
  height: number
  /** Minimum size for resize. Falls back to (width, height) if omitted. */
  minWidth?: number
  minHeight?: number
  /** Open-time cap for presets that scale via workAreaFraction — a window
   *  spanning a 4K display is unusable, so the scaled size is clamped into
   *  [minWidth, maxWidth] × [minHeight, maxHeight]. Does NOT limit user
   *  resizing (that's Electron's own maxWidth/maxHeight option). */
  maxWidth?: number
  maxHeight?: number
  /** Scale the window to this fraction of the display's work area at open
   *  (clamped to min/max), instead of the fixed width/height. Used for
   *  windows whose content reflows — the best visual size tracks the
   *  user's resolution rather than a design-time pixel count. */
  workAreaFraction?: number
  title: string
  // Chrome policy:
  //   'frameless'  → hide the OS title bar (custom in-window bar drawn
  //                  by the renderer; transparent + frame:false)
  //   'native'     → keep the OS title bar (opaque + frame:true)
  //   undefined    → defaults to LIVE2D_CHROME (frameless) for backwards compat
  // New presets should pick one explicitly; old presets can stay undefined.
  chrome?: 'frameless' | 'native'
  // BrowserWindowConstructorOptions overrides applied on top of the
  // chosen chrome. Use to opt into a different chrome (e.g. an OS window
  // with frame for debugging) or to tweak a single field.
  overrides?: Partial<BrowserWindowConstructorOptions>
  // Default alwaysOnTop for this preset. `true` keeps the window
  // above regular apps; `'modal-panel'` adds the modal z-bucket so
  // it sits above Electron's own alwaysOnTop surfaces (e.g. the
  // bubble overlay). `undefined` / `false` = regular window.
  // Runtime callers can override per-open via `openWindow(name, { alwaysOnTop })`.
  alwaysOnTop?: boolean | 'modal-panel'
  /** Keep the BrowserWindow alive (hidden) on close instead of destroying
   *  it, so reopening is instant — the loaded React state survives. The
   *  app's before-quit force-destroys hidden windows so they never trap
   *  the exit. Set on windows the user opens repeatedly (console, agents). */
  hideOnClose?: boolean
  /** Dedicated HTML entry for this window (e.g. 'ask.html'). When set, the
   *  window loads that file directly instead of index.html?window=<name> —
   *  a lightweight popup then skips the shared heavy entry (react-query,
   *  the dispatcher, every window's CSS) and boots into its own minimal
   *  chunk for instant first open. */
  entryHtml?: string
}

// Resolve which chrome a preset uses. The chrome policy determines
// whether the OS draws a title bar (and whether the window is opaque):
//   'frameless' → LIVE2D_CHROME (transparent + frame:false + custom bar)
//   'native'    → OPAQUE + frame:true (OS draws title bar; content
//                 window is opaque so the user can actually see it)
//   undefined   → 'frameless' (backwards-compat default).
export function chromeFor(preset: WindowPreset): Partial<BrowserWindowConstructorOptions> {
  if (preset.chrome === 'native') {
    // Opaque + native chrome with full OS title-bar affordances
    // (close + min + max + drag + resize). Without `transparent:
    // false` the window would inherit the pet's translucency and
    // the user would see through to whatever's behind — the
    // previous "settings window is invisible" bug.
    return {
      icon: ICON_IMAGE.isEmpty() ? ICON_PATH : ICON_IMAGE,
      transparent: false,
      frame: true,
      alwaysOnTop: false,
      resizable: true,
      minimizable: true,
      maximizable: true,
      skipTaskbar: false,
      hasShadow: true,
      show: false,
      backgroundColor: '#ffffff',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    }
  }
  return { ...LIVE2D_CHROME, ...preset.overrides }
}

export const WINDOW_PRESETS: Record<string, WindowPreset> = {
  // Console (settings) uses the OS-drawn native title bar (opaque +
  // frame:true) so the user gets familiar drag/close/min/max affordances.
  // The window is resizable — the renderer's content reflows as the
  // window grows / shrinks. NOT alwaysOnTop by default so the user
  // can always reach the pet below.
  // Size: workAreaFraction scales with the display (1080p → 1280×832,
  // the maxWidth/maxHeight cap — a console wider than that is unusable);
  // width/height below are only the small-screen fallback floor.
  // Console (settings) now carries the upstream agents titlebar + token chrome
  // (frameless + the upstream in-window Titlebar/WindowControls), so it reads as
  // the same shell as the agents window. Resizable + maximizable so the
  // settings reflow; NOT alwaysOnTop by default (the pet must stay reachable).
  console: {
    width: 960,
    height: 680,
    minWidth: 720,
    minHeight: 480,
    maxWidth: 1280,
    maxHeight: 840,
    workAreaFraction: 0.8,
    title: '控制台',
    chrome: 'frameless',
    overrides: {
      resizable: true,
      minimizable: true,
      maximizable: true,
      backgroundColor: '#f8fafd',
    },
    hideOnClose: true,
  },
  // Agents window — the dsh web app in a Lucky window. Frameless so it carries
  // the same shared standard titlebar as every other Lucky window: dsh draws no
  // window chrome of its own (its own desktop shell keeps the OS frame), so
  // nothing has to be suppressed to make room for it. Resizable + maximizable
  // so the chat reflows; NOT alwaysOnTop by default (the pet's action-panel can
  // still open it above the console with a per-open flag).
  agents: {
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    maxWidth: 1600,
    maxHeight: 1000,
    workAreaFraction: 0.85,
    title: 'Lucky Agents',
    // Frameless — same shared standard titlebar as the console window. The dsh
    // app is a child WebContentsView the main process places below that
    // titlebar (agents-dsh.ts), not a frame inside this window's document.
    chrome: 'frameless',
    overrides: {
      resizable: true,
      minimizable: true,
      maximizable: true,
      backgroundColor: '#f9fafb',
    },
    hideOnClose: true,
  },
  // Ask window — the LLM ask interrupt surface. Geometry + chrome +
  // alwaysOnTop level are derived from the shared ASK_DEFAULTS so
  // the renderer-side config (which mounts the same window) and the
  // main-side factory never disagree on size, title, or z-bucket.
  // Add a new ask preset = edit ASK_DEFAULTS.window; nothing else.
  ask: ((): WindowPreset => {
    const w = ASK_DEFAULTS.window
    return {
      width: w.width,
      height: w.height,
      minWidth: w.minWidth ?? w.width,
      minHeight: w.minHeight ?? w.height,
      title: w.title,
      alwaysOnTop: w.alwaysOnTop,
      chrome: w.chrome,
      entryHtml: 'ask.html',
      // Prewarm: the ask window parks hidden after a reply (closeAsk ->
      // hide) so the next question reopens instantly with React state
      // already mounted. Without this, window.close() / an OS close would
      // destroy the window and force a fresh chunk-load on every question.
      hideOnClose: true,
    }
  })(),
  // Approval window — the tool-call interrupt surface. Sibling of ask;
  // geometry + chrome + alwaysOnTop come from APPROVAL_DEFAULTS so the
  // renderer-side window and the main factory never disagree. The window
  // auto-sizes to content, so width/height here are only the initial size
  // and the mins are the floor the auto-size clamp respects.
  approval: ((): WindowPreset => {
    const w = APPROVAL_DEFAULTS.window
    return {
      width: w.width,
      height: w.height,
      minWidth: w.minWidth,
      minHeight: w.minHeight,
      title: w.title,
      alwaysOnTop: w.alwaysOnTop,
      chrome: w.chrome,
      entryHtml: 'approval.html',
      hideOnClose: true,
    }
  })(),
}
