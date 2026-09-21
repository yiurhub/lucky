// Independent "approval" OS window — the tool-call interrupt surface. A
// sibling of the ask window: when an LLM tool call pauses for a human
// decision, this window opens so the verdict is never clipped by the pet's
// small rect or buried inside a settings sub-page. Built on the shared
// window-registry (chrome + load behaviour come from WINDOW_PRESETS.approval
// + LIVE2D_CHROME); this module owns only what's approval-specific:
//
//   - Opener tracking: the verdict is routed back to whichever window opened
//     the approval (pet chat OR the agents panel in settings), so each
//     surface resumes its own turn its own way. ask hard-codes the pet;
//     approval can't, so the opener's webContents is captured from the
//     `approval:open` IPC sender.
//   - Settled-once delivery: the window calls `approval:reply` on any close
//     (pick OR dismiss), but the OS can also kill the window out of band.
//     `deliverVerdict` sets a `delivered` flag on the first verdict, so a
//     reply + the closed handler can't double-resume the agent.
//   - pendingReq buffer + `approval:getPending` so the renderer recovers
//     from the did-finish-load race (the IPC push fires before React mounts).
//
// State lifecycle:
//   - opener calls `approval:open` with { toolName, arguments, sandbox, preset, reason }
//   - main opens (or reuses) the window, parks the request, forwards it via
//     `approval:request`; `approval:opened` tells the opener to lock input
//   - the window shows the call; user picks → `approval:reply`
//   - main forwards the verdict to the opener as `approval:verdict`,
//     `approval:closed` releases the input lock, window closes
import { ipcMain, screen, type WebContents } from 'electron'
import {
  APPROVAL_DEFAULTS,
  ApprovalReplySchema,
  ApprovalRequestSchema,
  type ApprovalReply,
  type ApprovalRequest,
} from '@lucky/contracts/approval-config.js'
import { buildStandardWindow, getWindow, openWindow, registerWindow, type WindowFactory } from './window-registry.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('approval')
import { errorMessage } from '@lucky/util-core/errors.js'

let pendingReq: ApprovalRequest | null = null
// Verdict-delivered guard, decoupled from `pendingReq`: the renderer drains
// `pendingReq` on mount (getPending, a did-finish-load race recovery), so
// guarding delivery on it would drop the real verdict the moment the window
// mounted. `delivered` tracks only the verdict lifecycle; reset per open.
let delivered = false
// Captured from the `approval:open` sender — the window whose turn is paused.
// The approval window itself has a different webContents, so replies (which
// come from the approval window) never overwrite this.
let opener: WebContents | null = null

function approvalWindow() {
  return getWindow('approval')
}

function closeApproval(): void {
  // hide() (not destroy()): the approval window is prewarmed — it stays
  // alive hidden after a verdict so the next tool approval reopens instantly
  // (openWindow shows the cached instance). hide() skips the OS teardown
  // that close() runs (which can hang at modal-panel z-order on Windows);
  // the window is force-destroyed only on app quit (before-quit). Registry
  // miss is fine — the generic window:close handler is the fallback path.
  approvalWindow()?.hide()
}

/** Forward a verdict to the opener exactly once. The `delivered` flag (not
 *  `pendingReq`) makes the (reply → closed) sequence idempotent: the OS
 *  killing the window after a reply can't trigger a second resume. */
function deliverVerdict(verdict: ApprovalReply): void {
  if (delivered) return
  delivered = true
  if (opener && !opener.isDestroyed()) {
    opener.send('approval:verdict', verdict)
  }
}

export function registerApprovalIpc(): void {
  // Factory: standard chrome + load behaviour; the only approval-specific
  // bit is the closed handler, which both releases the opener's input lock
  // and delivers a reject fallback if the window died without a reply.
  const factory: WindowFactory = (preset, opts) => {
    const win = buildStandardWindow('approval', preset, opts)
    win.on('closed', () => {
      // Reject anything still pending so a window killed out of band (Esc,
      // X, OS force-quit) never leaves the agent hanging.
      deliverVerdict({ behavior: 'deny' })
      if (opener && !opener.isDestroyed()) {
        opener.send('approval:closed', { id: 'current' })
      }
    })
    return win
  }
  registerWindow('approval', factory)

  h('approval:open', (e, payload: unknown) => {
    const parsed = ApprovalRequestSchema.safeParse(payload)
    if (!parsed.success) {
      throw new Error(`approval:open invalid: ${parsed.error.issues[0]?.message ?? 'bad shape'}`)
    }
    // Capture the opener BEFORE opening the window — openWindow creates a
    // separate webContents for the approval window, and replies arrive from
    // that one, so this must be set from the opening window's sender.
    opener = e.sender
    const req = parsed.data
    pendingReq = req
    delivered = false
    log.info(`open: ${req.toolName}${req.preset ? ` (${req.sandbox ?? '-'} × ${req.preset})` : ''}`)

    // The window opens at the ask geometry immediately (ready-to-show
    // reveals it); the renderer's fit later grows it for tall content.
    if (!openWindow('approval', { alwaysOnTop: 'modal-panel' })) return false
    // Notify the opener to lock input before the window shows — a racing
    // send must not start a second turn while a decision is pending.
    if (!opener.isDestroyed()) opener.send('approval:opened', { id: 'current' })
    const win = approvalWindow()
    if (!win) return true
    // A reused, still-open window just refocuses.
    if (win.isVisible()) win.focus()

    const send = (): void => {
      if (win.isDestroyed()) return
      win.webContents.send('approval:request', req)
    }
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
    else send()
    return true
  })

  h('approval:reply', (_e, payload: unknown) => {
    const parsed = ApprovalReplySchema.safeParse(payload)
    if (!parsed.success) {
      throw new Error(`approval:reply invalid: ${parsed.error.issues[0]?.message ?? 'bad shape'}`)
    }
    deliverVerdict(parsed.data)
    // Release the opener's input lock. The prewarmed window hides (not
    // closes) on reply, so the factory's `closed` handler — which would
    // otherwise send this — never fires; emit it explicitly here.
    if (opener && !opener.isDestroyed()) opener.send('approval:closed', { id: 'current' })
    // Defer hide so the IPC verdict reaches the opener before the window
    // is hidden.
    setImmediate(() => { closeApproval() })
    return true
  })

  // Pull + clear the pending request. The approval renderer calls this on
  // mount to recover from the did-finish-load race.
  h('approval:getPending', () => {
    const req = pendingReq
    pendingReq = null
    return req
  })

  // Renderer-driven auto-size (mirrors flyout:resize): the approval window
  // measures its own content and asks to be resized to fit. Clamped to the
  // work area; the window stays dead-centre on the screen through every
  // resize so the dialog reads as a modal, not a drifting panel.
  h('approval:resize', (_e, w: unknown, h: unknown) => {
    const win = approvalWindow()
    if (!win || win.isDestroyed()) return true
    if (!Number.isFinite(w) || !Number.isFinite(h) || (w as number) <= 0 || (h as number) <= 0) return true
    const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
    const minW = APPROVAL_DEFAULTS.window.minWidth
    const minH = APPROVAL_DEFAULTS.window.minHeight
    const width = Math.round(Math.max(minW, Math.min(w as number, Math.floor(sw * 0.92))))
    const height = Math.round(Math.max(minH, Math.min(h as number, Math.floor(sh * 0.92))))
    win.setBounds({
      x: Math.round((sw - width) / 2),
      y: Math.round((sh - height) / 2),
      width,
      height,
    })
    return true
  })
}

// Thin handle wrapper — same pattern as ask.ts / index.ts, but the event is
// forwarded so `approval:open` can capture the opener's webContents. Wraps
// every handler with error logging so a throw surfaces in main logs instead
// of turning into an unhandled promise rejection.
const h = (ch: string, fn: (e: Electron.IpcMainInvokeEvent, ...args: never[]) => unknown) => {
  ipcMain.handle(ch, async (e, ...args: unknown[]) => {
    try {
      return await fn(e, ...(args as never[]))
    } catch (err) {
      log.error(`IPC ${ch} -> throw: ${errorMessage(err)}`)
      throw err
    }
  })
}
