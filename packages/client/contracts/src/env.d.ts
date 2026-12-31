// Ambient `window.lucky` type — mirrors the IPC shape exposed by
// `apps/desktop/src/preload.ts` so the renderer gets accurate types for
// every method. Kept in lockstep with the preload — when adding a
// new IPC, update both files in the same change.


import type {
  ShellSettings,
} from './types.js'
import type { DesktopUpdateChannel, DesktopUpdateState } from './update.js'
import type { TrayWindowState } from './tray.js'
import type { AskReply } from './ask-config.js'
import type {
} from '@lucky/api-types'
import type { UsageResult } from '@lucky/api-types'
import type { ProviderMeta, UsageScript } from '@lucky/settings'

export interface LuckyAPI {
  settings: {
    get(): Promise<ShellSettings>
    update(patch: Partial<ShellSettings>): Promise<ShellSettings>
  }
  system: {
    info(): Promise<{
      name: string
      version: string
      electron: string
      node: string
      chrome: string
      platform: string
    }>
  }
  dsh: {
    /** Open a session in the agents window's dsh app. Main opens-or-focuses
     *  the window and calls the page global lucky's dsh client bundle exposes
     *  (dsh's own uiWorkspace.openSession) — true once the page ran it, false
     *  if the app never booted within the retry window. */
    openSession(sessionId: string): Promise<boolean>
  }
  approval: {
    open(token: string): Promise<boolean>
    bind(): Promise<string | null>
    close(): Promise<boolean>
    resize(width: number, height: number): Promise<boolean>
  }
  window: {
    open(name: string, opts?: { alwaysOnTop?: boolean | 'modal-panel' }): Promise<boolean>
    setAlwaysOnTop(on: boolean): Promise<void>
    setIgnoreMouseEvents(ignore: boolean, forward?: boolean): Promise<void>
    moveBy(dx: number, dy: number): Promise<void>
    dragEnd(): Promise<void>
    close(): Promise<void>
    resizeToFit(width: number, height: number): Promise<void>
    /** Report this window's titlebar height so main can place a child view
     *  beneath it (the agents window's dsh app). Measured in the renderer —
     *  the height is padding-driven, not a constant main could know. */
    setTitlebarHeight(height: number): Promise<void>
    /** Bring the Live2D pet window back to the front. */
    showPet(): Promise<void>
    /** Show or hide the Live2D pet window. */
    setPetVisible(visible: boolean): Promise<void>
    /** Report whether the followed session's persona resolves to an installed
     *  Live2D model; the shell only shows the pet window while true. */
    setPetModelAvailable(available: boolean): Promise<void>
    /** Whether the Live2D pet window is on screen (a parked pet reads false). */
    isPetVisible(): Promise<boolean>
    /** Frameless-window controls (upstream-clone console titlebar). */
    windowControls: {
      minimize(): Promise<void>
      maximize(): Promise<void>
      unmaximize(): Promise<void>
      isMaximized(): Promise<boolean>
      close(): Promise<void>
      maximizedChanged: {
        on(cb: (payload: { is_maximized: boolean }) => void): () => void
      }
    }
  }
  /** Tray popup window lifecycle (present only in the tray document). */
  tray: {
    /** Report the menu's measured content box; the shell anchors and shows it. */
    fit(width: number, height: number): Promise<boolean>
    close(): Promise<boolean>
    /** Current open state + window visibility (covers the cold-load race). */
    state(): Promise<TrayWindowState>
    /** Tell the shell the tray document's plugins are mounted and can receive
     *  a queued left-click activation (`tray:activate`). */
    ready(): Promise<boolean>
  }
  app: {
    quit(): Promise<void>
  }
  flyout: {
    open(opts: { kind: 'personas' | 'tts' | 'models' }): Promise<boolean>
    close(): Promise<boolean>
    /** Report the measured panel border-box; the first fit reveals the flyout. */
    resize(w: number, h: number): Promise<boolean>
  }
  bubble: {
    show(): Promise<boolean>
    pushAnchor(client: { x: number; y: number }): Promise<boolean>
    /** Overlay → main: the bubble stack is empty — drop the window. */
    empty(): Promise<boolean>
  }
  voice: {
    /** Arm the registered STT provider's recognizer for `modelId` (empty =
     *  provider default). Main downloads/caches on first use (voice:status)
     *  and emits voice:listening + voice:transcript. */
    start(opts: { modelId?: string }): Promise<void>
    /** Feed one 16 kHz mono 16-bit PCM buffer from the AudioWorklet. */
    audio(buf: ArrayBuffer): void
    /** Stop dictation; main decodes + flushes a final voice:transcript. */
    stop(): Promise<void>
    /** Register the OS-wide dictation hotkey (null clears it). Each press
     *  arrives as a `voice:hotkey` event — toggle start/stop. */
    hotkey: {
      register(hotkey: string | null): Promise<void>
    }
    models: {
      list(): Promise<{ id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean; default?: boolean }[]>
      download(modelId: string): Promise<void>
      pause(modelId: string): Promise<boolean>
      resume(modelId: string): Promise<boolean>
      cancel(modelId: string): Promise<boolean>
      remove(modelId: string): Promise<void>
    }
  }
  live2d: {
    /** Register global motion/expression hotkeys. Each fire posts the action
     *  to the backend bus; the pet window is the one stage executor. */
    hotkeys: {
      register(
        bindings: Array<{
          key: string
          action: { kind: 'motion' | 'expression'; name: string; mode?: 'replace' | 'stack' }
        }>
      ): Promise<void>
    }
  }
  ask: {
    open(token: string): Promise<boolean>
    bind(): Promise<string | null>
    close(): Promise<boolean>
  }
  updates: {
    status(): Promise<DesktopUpdateState>
    check(): Promise<DesktopUpdateState>
    download(version: string): Promise<DesktopUpdateState>
    install(version: string): Promise<DesktopUpdateState>
    channel: {
      get(): Promise<DesktopUpdateChannel>
      set(channel: DesktopUpdateChannel): Promise<DesktopUpdateState>
    }
    onState(cb: (state: DesktopUpdateState) => void): () => void
  }
  events: {
    on(channel: string, cb: (payload: unknown) => void): () => void
    emit(channel: string, payload: unknown): void
    onLocal(channel: string, cb: (payload: unknown) => void): () => void
  }
}

declare global {
  interface Window {
    /** Present only when a desktop shell wraps this document. Read it
     *  through `@lucky/client-runtime/host.js`, never directly. */
    lucky?: LuckyAPI
  }
}

export {}
