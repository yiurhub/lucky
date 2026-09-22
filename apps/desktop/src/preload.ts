import { contextBridge, ipcRenderer } from 'electron'
import type { Settings, SessionStats } from '@lucky/contracts/types.js'
import type { AskAnyRequest, AskReply } from '@lucky/contracts/ask-config.js'
import { AGENTS_TITLEBAR_CHANNEL } from '@lucky/contracts/dsh-host.js'
import type { ApprovalRequest, ApprovalReply } from '@lucky/contracts/approval-config.js'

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
    get: (): Promise<Settings> => invoke<Settings>('settings:get'),
    // The Zod-parsed default settings, used by the renderer's
    // "reset to default" affordances. Source of truth stays in
    // main/settings.ts.
    update: (patch: Partial<Settings>): Promise<Settings> => invoke<Settings>('settings:update', patch),
  },
  system: {
    /** Build + runtime info. Sourced from package.json + process.versions
     *  in main; the renderer just reads it. Use for the About panel. */
    info: (): Promise<SystemInfo> => invoke<SystemInfo>('system:info'),
  },
  live2d: {
    // Flyout / UI window → main → every renderer. Main forwards to all
    // windows; the pet window's app.tsx subscriber picks it up and calls
    // the active StageController. No-op when no pet has a stage mounted.
    dispatch: (payload: {
      kind: 'motion' | 'expression'
      name: string
      index?: number
      file?: string
      mode?: 'replace' | 'stack'
    }): Promise<boolean> => {
      // Also emit locally — main skips the sender window, so a same-window
      // flyout → pet dispatch would otherwise be silently dropped.
      window.dispatchEvent(new CustomEvent('lucky:live2d:dispatch', { detail: payload }))
      return invoke<boolean>('live2d:dispatch', payload)
    },
    // Pet → main → every other window. Carries the live model's
    // motion / expression names so flyouts opened after a model switch
    // can re-render without racing the action panel's snapshot.
    publishModel: (payload: {
      motions: string[]
      expressions: string[]
      parts?: Array<{ id: string; w: number; h: number }>
    }): void => {
      ipcRenderer.send('live2d:publish-model', payload)
    },
    // Flyout → main → pet window: please re-send current model info.
    // Use this on flyout mount so we don't have to wait for the next
    // persona switch before the list paints.
    requestModel: (): void => {
      ipcRenderer.send('live2d:request-model-info')
      // Also emit locally so the pet in the same window can respond —
      // main skips the sender when forwarding.
      window.dispatchEvent(new CustomEvent('lucky:live2d:request-model-info'))
    },
    // Global hotkey registration. Renderer pushes the user's
    // `global`-scoped bindings whenever the config changes; main
    // unregisters the previous set, then registers the new one via
    // Electron's `globalShortcut`. Each binding fires
    // `live2d:dispatch` on the same BrowserWindow that owns the
    // pet so the stage handles it the same way as window-scoped binds.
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
    // Opener (pet chat or agents panel) → main: open the approval OS
    // window with the paused tool call. Main parks the request, opens the
    // window, and forwards it via 'approval:request'. The wire shape is
    // shared with main (Zod-validated on both sides).
    open: (req: ApprovalRequest): Promise<boolean> => invoke<boolean>('approval:open', req),
    // Approval window → main: user picked. Main forwards the verdict to
    // the opener as 'approval:verdict' so each surface resumes its own
    // turn its own way (the pet resumes over the chat stream).
    reply: (verdict: ApprovalReply): Promise<boolean> => invoke<boolean>('approval:reply', verdict),
    // Approval window → main: pull the current pending request. Used on
    // mount to recover from the did-finish-load race (the 'approval:
    // request' push fires before React registers the listener).
    getPending: (): Promise<ApprovalRequest | null> => invoke<ApprovalRequest | null>('approval:getPending'),
    // Approval window → main: auto-size to content. Mirrors flyout:resize.
    resize: (width: number, height: number): Promise<boolean> => invoke<boolean>('approval:resize', width, height),
  },
  chat: {
    /** Pet window → main → agents window: forward one streamed chat event so
     *  the agents window mirrors the live2d conversation live in whichever
     *  conversation row matches the pet's active session. Display-only and
     *  one-way — the agents window's own sends are never echoed back to the
     *  pet. Fire-and-forget (`ipcRenderer.send`); main drops it silently when
     *  no agents window is open, so forwarding unconditionally is cheap. */
    forwardChunk: (sessionId: string, event: unknown): void => {
      ipcRenderer.send('chat:forward-chunk', { sessionId, event })
    },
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
  flyout: {
    // Open a flyout window. The main process centers it on the pet
    // (live2d) window — no anchor coords needed. `state` is handed to
    // the flyout on ready (used by the TTS flyout to seed its values).
    open: (opts: { kind: 'personas' | 'tts' | 'models'; state?: unknown }): Promise<boolean> =>
      invoke<boolean>('flyout:open', opts),
    close: (): Promise<boolean> => invoke<boolean>('flyout:close'),
    // Tell the main process to fit the flyout window to its measured content.
    resize: (w: number, h: number): Promise<boolean> => invoke<boolean>('flyout:resize', w, h),
  },
  bubble: {
    // Pet window → main: push the render-ready AI bubble list + the head
    // anchor (in PET client coords). Main forwards messages to the overlay
    // window and translates the anchor into the overlay's own client coords.
    pushMessages: (bubbles: unknown): Promise<boolean> => invoke<boolean>('bubble:push-messages', bubbles),
    pushAnchor: (client: { x: number; y: number }): Promise<boolean> => invoke<boolean>('bubble:push-anchor', client),
    // Pet window → main → overlay: signal "the AI stream just ended, start
    // your destroy countdown". The overlay is a separate OS window so the
    // pet can't reach it directly; this routes the signal through main.
    notifyAiEnd: (): Promise<boolean> => invoke<boolean>('bubble:notify-ai-end'),
    // Overlay → main: its stack is empty, so there is nothing to paint and
    // main can drop the window (an idle overlay costs the compositor).
    empty: (): Promise<boolean> => invoke<boolean>('bubble:empty'),
    // Overlay → main: it has mounted + registered its listeners, so replaying
    // any content that streamed in during the lazy load lands on a listener
    // (did-finish-load fires too early, before that effect runs).
    ready: (): Promise<boolean> => invoke<boolean>('bubble:ready'),
  },
  voice: {
    // Pet → main: arm the offline Whisper recognizer for `modelId`. Main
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
    // Settings panel: list cached models + pre-download / remove. Mirrors
    // the same `voice:status` progress channel the dictation hotkey uses,
    // so the settings UI shows the same download bar.
    models: {
      list: (): Promise<
        { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]
      > =>
        invoke('voice:models:list') as Promise<
          { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]
        >,
      download: (modelId: string): Promise<void> => invoke<void>('voice:models:download', modelId),
      pause: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:pause', modelId),
      resume: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:resume', modelId),
      cancel: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:cancel', modelId),
      remove: (modelId: string): Promise<void> => invoke<void>('voice:models:remove', modelId),
    },
  },
  ask: {
    // Pet window → main: open the ask window with the LLM's question.
    // Main parks the window above the head anchor (or centers it) and
    // forwards the request via the 'ask:request' event. CC AskUserQuestion
    // parity: the wire shape is `{ questions: [{question, header,
    // options: [{label, description?, preview?}], multiSelect?}] }`.
    open: (req: AskAnyRequest): Promise<boolean> => invoke<boolean>('ask:open', req),
    // Ask window → main: user picked options. Main forwards to the
    // opener as 'ask:reply' so the renderer's chat handler can resume
    // the agent through the normal chat pipeline (which drives bubbles
    // + TTS). CC parity: `{ answers: { [questionText]: 'label' } }`,
    // multi-select labels comma-joined to match the tool's
    // flatten-into-string contract.
    reply: (choice: AskReply): Promise<boolean> => invoke<boolean>('ask:reply', choice),
    // Ask window → main: pull the current pending request. Used on
    // mount to recover from the did-finish-load race (the IPC push
    // `ask:request` fires before React registers the listener, so the
    // first event on a fresh window is lost without this). Clears the
    // pending slot on read so a stale question can't survive a reply.
    getPending: (): Promise<AskAnyRequest | null> => invoke<AskAnyRequest | null>('ask:getPending'),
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

export type LuckyAPI = typeof api
