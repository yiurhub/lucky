import { contextBridge, ipcRenderer } from 'electron'
import type { SessionStats, ShellSettings } from '@lucky/contracts/types.js'

import { AGENTS_TITLEBAR_CHANNEL } from '@lucky/contracts/dsh-host.js'
import type { DesktopUpdateChannel, DesktopUpdateState } from '@lucky/contracts/update.js'
import type { TrayWindowState } from '@lucky/contracts/tray.js'

export interface SystemInfo {
  name: string
  version: string
  electron: string
  node: string
  chrome: string
  platform: string
}

export interface Session {
  id: string
  persona: string
  model: string
  createdAt: number
  updatedAt: number
  boundPersona?: string
  active?: boolean
  /** Current-snapshot stats inlined by the list endpoint — powers the
   *  card's role bars + usage ring without a per-row round-trip.
   *  Same shape as `sessions:stats` but `historical: false`, so the
   *  cumulative counters (`tokensByRole` / `cacheRead`) read 0. */
  stats?: SessionStats | null
}

export interface Tool {
  name: string
  description: string
  enabled: boolean
  source: 'builtin' | 'skill' | 'mcp' | 'live2d'
  /** Originating MCP server name (only meaningful when source === 'mcp'). */
  mcpServer?: string
}

/** Write-path responses arrive as the main process's BackendResult envelope:
 *  HTTP failure → `{ ok: false, status, error }`, success → the route body
 *  (whose own `status: 'error'` means "saved but the connect probe failed").
 *  `needsAuth` rides both branches: a 401/403 verdict on a failed write, or a
 *  parked (auth: oauth) entry that saved and awaits the flow. */
export type McpWriteEnvelope =
  | {
    ok: true
    data: { ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean }
  }
  | { ok: false; status: number; error?: string; needsAuth?: boolean }

const invoke = <T>(ch: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(ch, ...args) as Promise<T>

const api = {
  settings: {
    get: (): Promise<ShellSettings> => invoke<ShellSettings>('settings:get'),
    // The Zod-parsed default settings, used by the renderer's
    // "reset to default" affordances. Source of truth stays in
    // main/settings.ts.
    update: (patch: Partial<ShellSettings>): Promise<ShellSettings> => invoke<ShellSettings>('settings:update', patch),
  },
  system: {
    /** Build + runtime info. Sourced from package.json + process.versions
     *  in main; the renderer just reads it. Use for the About panel. */
    info: (): Promise<SystemInfo> => invoke<SystemInfo>('system:info'),
  },
  live2d: {
    /** Register global motion/expression hotkeys. Each fire posts the action
     *  to the backend bus; the pet window is the one stage executor. */
    hotkeys: {
      register: (
        bindings: Array<{
          key: string
          action: { kind: 'motion' | 'expression'; name: string; mode?: 'replace' | 'stack' }
        }>,
      ): Promise<void> => invoke<void>('live2d:hotkeys:register', bindings),
    },
  },
  approval: {
    // Opener → main: open the approval OS window for a channel token. The
    // request and verdict themselves travel over the same-origin channel.
    open: (token: string): Promise<boolean> => invoke<boolean>('approval:open', token),
    bind: (): Promise<string | null> => invoke<string | null>('approval:bind'),
    close: (): Promise<boolean> => invoke<boolean>('approval:close'),
    // Approval window → main: auto-size to content. Mirrors flyout:resize.
    resize: (width: number, height: number): Promise<boolean> => invoke<boolean>('approval:resize', width, height),
  },
  dsh: {
    // Open a session in the agents window's dsh app. Main focuses the window
    // and executes the page global lucky's dsh client bundle exposes, so the
    // navigation runs inside the page on dsh's own uiWorkspace service.
    openSession: (sessionId: string): Promise<boolean> => invoke<boolean>('dsh:open-session', sessionId),
  },
  window: {
    // Open any registered OS window by its preset name (e.g. 'console').
    // The main process opens-or-focuses the window; returns true if it
    // ended up open. Use this for ALL secondary windows — don't add new
    // IPC channels per window. Pass `alwaysOnTop` to opt a window into
    // the modal z-bucket (or `false` to demote a default-on-top preset).
    open: (name: string, opts?: { alwaysOnTop?: boolean | 'modal-panel' }): Promise<boolean> =>
      invoke<boolean>('window:open', name, opts),
    /** Per-agent pet window — opens (or focuses) a dedicated Live2D
     *  window for the given agent id. The main agent ("main") uses the
     *  legacy single-window path; other agents open additional windows. */
    setAlwaysOnTop: (on: boolean): Promise<void> => invoke<void>('window:setAlwaysOnTop', on),
    setIgnoreMouseEvents: (ignore: boolean, forward?: boolean): Promise<void> =>
      invoke<void>('window:setIgnoreMouseEvents', ignore, forward),
    moveBy: (dx: number, dy: number): Promise<void> => invoke<void>('window:moveBy', dx, dy),
    dragEnd: (): Promise<void> => invoke<void>('window:dragEnd'),
    close: (): Promise<void> => invoke<void>('window:close'),
    resizeToFit: (width: number, height: number): Promise<void> => invoke<void>('window:resizeToFit', width, height),
    /** Report this window's titlebar height so main can place a child view
     *  beneath it. The height is padding-driven, so it is measured in the
     *  renderer and never mirrored as a constant. */
    setTitlebarHeight: (height: number): Promise<void> => invoke<void>(AGENTS_TITLEBAR_CHANNEL, height),
    /** Bring the Live2D pet window back to the front. */
    showPet: (): Promise<void> => invoke<void>('window:showPet'),
    /** Show or hide the Live2D pet window (tray show/hide row). */
    setPetVisible: (visible: boolean): Promise<void> => invoke<void>('window:setPetVisible', visible),
    /** Report whether the followed session's persona resolves to an installed
     *  Live2D model (the shell owns the resulting window visibility). */
    setPetModelAvailable: (available: boolean): Promise<void> => invoke<void>('window:setPetModelAvailable', available),
    /** Whether the Live2D pet window is on screen (a parked pet reads false). */
    isPetVisible: (): Promise<boolean> => invoke<boolean>('window:isPetVisible'),
    // Frameless-window controls for the upstream-clone console titlebar
    // (ipcBridge.windowControls parity).
    windowControls: {
      minimize: (): Promise<void> => invoke<void>('window:minimize'),
      maximize: (): Promise<void> => invoke<void>('window:maximize'),
      unmaximize: (): Promise<void> => invoke<void>('window:unmaximize'),
      isMaximized: (): Promise<boolean> => invoke<boolean>('window:isMaximized'),
      close: (): Promise<void> => invoke<void>('window:close'),
      /** Subscribe to maximize/restore transitions; fires { is_maximized }. */
      maximizedChanged: {
        on: (cb: (payload: { is_maximized: boolean }) => void): (() => void) =>
          api.events.on('window:maximized-changed', cb as (payload: unknown) => void),
      },
    },
  },
  tray: {
    // Tray popup window lifecycle. The tray document reports its measured
    // content box; main anchors the popup at the tray icon and shows it.
    fit: (width: number, height: number): Promise<boolean> => invoke<boolean>('tray:fit', width, height),
    close: (): Promise<boolean> => invoke<boolean>('tray:close'),
    state: (): Promise<TrayWindowState> => invoke<TrayWindowState>('tray:state'),
    ready: (): Promise<boolean> => invoke<boolean>('tray:ready'),
  },
  app: {
    quit: (): Promise<void> => invoke<void>('app:quit'),
  },
  flyout: {
    // Open a flyout window. Main reveals it at its measured panel size,
    // centered on the pet window and clamped to the work area; seed values
    // travel over the same-origin flyout channel, not IPC.
    open: (opts: { kind: 'personas' | 'tts' | 'models' }): Promise<boolean> =>
      invoke<boolean>('flyout:open', opts),
    close: (): Promise<boolean> => invoke<boolean>('flyout:close'),
    // Report the measured panel box; the first fit reveals the window.
    resize: (w: number, h: number): Promise<boolean> => invoke<boolean>('flyout:resize', w, h),
  },
  bubble: {
    /** Pet → main: create/show the overlay. Bubble content travels over the
     *  same-origin BroadcastChannel, not IPC. */
    show: (): Promise<boolean> => invoke<boolean>('bubble:show'),
    /** Pet → main: the request/head geometry still belongs to the shell. */
    pushAnchor: (client: { x: number; y: number }): Promise<boolean> => invoke<boolean>('bubble:push-anchor', client),
    /** Overlay → main: its stack is empty — drop the window. */
    empty: (): Promise<boolean> => invoke<boolean>('bubble:empty'),
  },
  voice: {
    // Pet → main: arm the STT provider's recognizer for `modelId`. Main
    // downloads + caches the model on first use (progress arrives as
    // voice:status) and emits voice:listening / voice:transcript back to
    // THIS window.
    start: (opts: { modelId?: string }): Promise<void> => invoke<void>('voice:start', opts),
    // Pet → main: one 16 kHz mono 16-bit PCM buffer captured by the
    // AudioWorklet. Fire-and-forget; transcripts arrive as voice:transcript.
    audio: (buf: ArrayBuffer): void => {
      ipcRenderer.send('voice:audio', buf)
    },
    // Pet → main: stop dictation; main decodes + flushes a final voice:transcript.
    stop: (): Promise<void> => invoke<void>('voice:stop'),
    // Pet → main: register (or clear with null) the OS-wide dictation hotkey.
    // Each press arrives back as a `voice:hotkey` event (no keyup exists).
    hotkey: {
      register: (hotkey: string | null): Promise<void> => invoke<void>('voice:hotkey:register', hotkey),
    },
    // Settings panel: list cached models + pre-download / remove. Mirrors
    // the same `voice:status` progress channel the dictation hotkey uses,
    // so the settings UI shows the same download bar.
    models: {
      list: (): Promise<
        { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean; default?: boolean }[]
      > =>
        invoke('voice:models:list') as Promise<
          { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean; default?: boolean }[]
        >,
      download: (modelId: string): Promise<void> => invoke<void>('voice:models:download', modelId),
      pause: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:pause', modelId),
      resume: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:resume', modelId),
      cancel: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:cancel', modelId),
      remove: (modelId: string): Promise<void> => invoke<void>('voice:models:remove', modelId),
    },
  },
  ask: {
    // Opener → main: open the ask window for a channel token. The question
    // itself travels over the same-origin channel, not IPC.
    open: (token: string): Promise<boolean> => invoke<boolean>('ask:open', token),
    // Ask window → main: the token bound to this window; the verdict itself
    // goes over the channel.
    bind: (): Promise<string | null> => invoke<string | null>('ask:bind'),
    close: (): Promise<boolean> => invoke<boolean>('ask:close'),
  },
  updates: {
    status: (): Promise<DesktopUpdateState> => invoke<DesktopUpdateState>('updates:status'),
    check: (): Promise<DesktopUpdateState> => invoke<DesktopUpdateState>('updates:check'),
    download: (version: string): Promise<DesktopUpdateState> => invoke<DesktopUpdateState>('updates:download', version),
    install: (version: string): Promise<DesktopUpdateState> => invoke<DesktopUpdateState>('updates:install', version),
    channel: {
      get: (): Promise<DesktopUpdateChannel> => invoke<DesktopUpdateChannel>('updates:channel:get'),
      set: (channel: DesktopUpdateChannel): Promise<DesktopUpdateState> =>
        invoke<DesktopUpdateState>('updates:channel:set', channel),
    },
    onState(cb: (state: DesktopUpdateState) => void): () => void {
      const listener = (_: unknown, state: DesktopUpdateState): void => { cb(state) }
      ipcRenderer.on('update:state', listener)
      return () => { ipcRenderer.off('update:state', listener) }
    },
  },
  events: {
    on(channel: string, cb: (payload: unknown) => void): () => void {
      const listener = (_: unknown, p: unknown) => { cb(p) }
      ipcRenderer.on(channel, listener)
      return () => {
        ipcRenderer.off(channel, listener)
      }
    },
    emit(channel: string, payload: unknown): void {
      window.dispatchEvent(new CustomEvent(`lucky:${channel}`, { detail: payload }))
    },
    onLocal(channel: string, cb: (payload: unknown) => void): () => void {
      const handler = (e: Event) => { cb((e as CustomEvent).detail) }
      window.addEventListener(`lucky:${channel}`, handler)
      return () => { window.removeEventListener(`lucky:${channel}`, handler) }
    },
  },
}

contextBridge.exposeInMainWorld('lucky', api)

// ── The backend origin ───────────────────────────────────────────
// The shell resolves one address (a configured origin, else the bundled
// backend's loopback port) and publishes it here; the client reads it instead
// of keeping its own copy. Exposed before the document's own scripts run, so
// the very first request already has it.
const backendBase = process.env.LUCKY_BASE_URL
if (typeof backendBase === 'string' && backendBase !== '') {
  contextBridge.exposeInMainWorld('__luckyBaseUrl', backendBase)
}

// ── Local Live2D model origin ─────────────────────────────────────
// The shell serves `~/.lucky/live2d` over loopback so the moc3 and its
// textures stay off the backend's link. Unset means this machine has no model
// tree to serve and the client keeps the backend's URL.
const localLive2d = process.env.LUCKY_LIVE2D_LOCAL
if (typeof localLive2d === 'string' && localLive2d !== '') {
  contextBridge.exposeInMainWorld('__luckyLive2dLocal', localLive2d)
}

// ── Native theme mirror ───────────────────────────────────────────
// The theme presenter writes html[data-ds-theme-source]; forward it so
// Electron's native chrome follows the app palette instead of the OS while
// the user pinned light or dark.
let sentThemeSource: string | null = null
const sendThemeSource = (): void => {
  const value = document.documentElement.getAttribute('data-ds-theme-source')
  if (value === null || value === sentThemeSource) return
  sentThemeSource = value
  ipcRenderer.send('theme:set', value)
}
const observeThemeSource = (): void => {
  new MutationObserver(sendThemeSource).observe(document.documentElement, {
    attributeFilter: ['data-ds-theme-source'],
  })
  sendThemeSource()
}
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', observeThemeSource, { once: true })
} else {
  observeThemeSource()
}

export type LuckyAPI = typeof api
