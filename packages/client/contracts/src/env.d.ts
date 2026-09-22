// Ambient `window.lucky` type — mirrors the IPC shape exposed by
// `apps/desktop/src/preload.ts` so the renderer gets accurate types for
// every method. Kept in lockstep with the preload — when adding a
// new IPC, update both files in the same change.


import type {
  Settings,
} from './types.js'
import type { ApprovalRequest, ApprovalReply } from './approval-config.js'
import type { AskAnyRequest, AskReply } from './ask-config.js'
import type {
} from '@lucky/api-types'
import type { UsageResult } from '@lucky/api-types'
import type { ProviderMeta, UsageScript } from '@lucky/settings'

export interface LuckyAPI {
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>): Promise<Settings>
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
  chat: {
    /** Pet → main → agents: forward one streamed chat event so the agents
     *  window mirrors the live2d conversation (display-only, one-way). */
    forwardChunk(sessionId: string, event: unknown): void
  }
  dsh: {
    /** Open a session in the agents window's dsh app. Main opens-or-focuses
     *  the window and calls the page global lucky's dsh client bundle exposes
     *  (dsh's own uiWorkspace.openSession) — true once the page ran it, false
     *  if the app never booted within the retry window. */
    openSession(sessionId: string): Promise<boolean>
  }
  approval: {
    open(req: ApprovalRequest): Promise<boolean>
    reply(verdict: ApprovalReply): Promise<boolean>
    getPending(): Promise<ApprovalRequest | null>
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
  flyout: {
    open(opts: { kind: 'personas' | 'tts' | 'models'; state?: unknown }): Promise<boolean>
    close(): Promise<boolean>
    resize(w: number, h: number): Promise<boolean>
  }
  bubble: {
    pushMessages(bubbles: unknown): Promise<boolean>
    pushAnchor(client: { x: number; y: number }): Promise<boolean>
    notifyAiEnd(): Promise<boolean>
    /** Overlay → main: the bubble stack is empty — drop the window. */
    empty(): Promise<boolean>
    ready(): Promise<boolean>
  }
  voice: {
    /** Arm the offline Whisper recognizer for `modelId` (defaults to the
     *  multilingual model). Main downloads/caches on first use (voice:status)
     *  and emits voice:listening + voice:transcript. */
    start(opts: { modelId?: string }): Promise<void>
    /** Feed one 16 kHz mono 16-bit PCM buffer from the AudioWorklet. */
    audio(buf: ArrayBuffer): void
    /** Stop dictation; main decodes + flushes a final voice:transcript. */
    stop(): Promise<void>
    models: {
      list(): Promise<{ id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]>
      download(modelId: string): Promise<void>
      pause(modelId: string): Promise<boolean>
      resume(modelId: string): Promise<boolean>
      cancel(modelId: string): Promise<boolean>
      remove(modelId: string): Promise<void>
    }
  }
  live2d: {
    /** Flyout / UI window → main → every renderer. Main forwards to all
     *  windows; the pet window's app.tsx subscriber picks it up and calls
     *  the active StageController. No-op when no pet has a stage mounted. */
    dispatch(payload: {
      kind: 'motion' | 'expression'
      name: string
      index?: number
      file?: string
      mode?: 'replace' | 'stack'
    }): Promise<boolean>
    /** Pet → main → every other window. Carries the live model's
     *  motion / expression names so flyouts opened after a model switch
     *  can re-render without racing the action panel's snapshot. */
    publishModel(payload: {
      motions: string[]
      expressions: string[]
      parts?: Array<{ id: string; w: number; h: number }>
    }): void
    /** Flyout → main → pet window: please re-send current model info. */
    requestModel(): void
    /** Global hotkey registration. Renderer pushes the user's
     *  global-scoped bindings on every settings change; main unregisters
     *  the previous set, then registers the new one via globalShortcut. */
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
    open(req: AskAnyRequest): Promise<boolean>
    reply(choice: AskReply): Promise<boolean>
    getPending(): Promise<AskAnyRequest | null>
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
