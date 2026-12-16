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
//   - The request and verdict travel over the same-origin `lucky:approval`
//     channel, keyed by a per-open token; main carries only window lifecycle.
//     `approval:opened` / `approval:closed` keep the opener's input lock in sync.
//
// State lifecycle:
//   - opener publishes {token, request} on the channel, then calls
//     `approval:open(token)`
//   - main opens/reuses the window and binds the token to it
//   - the window resolves the request from the channel; the verdict goes back
//     on the same token
//   - main hides the window and releases the input lock
import { ipcMain, screen, type WebContents } from 'electron'
import { APPROVAL_DEFAULTS } from '@lucky/contracts/approval-config.js'
import { buildStandardWindow, getWindow, openWindow, registerWindow, type WindowFactory } from './window-registry.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('approval')
import { errorMessage } from '@lucky/util-core/errors.js'

// Verdict-delivered guard, decoupled from `pendingReq`: the renderer drains
// `pendingReq` on mount (getPending, a did-finish-load race recovery), so
// guarding delivery on it would drop the real verdict the moment the window
// mounted. `delivered` tracks only the verdict lifecycle; reset per open.
// Captured from the `approval:open` sender — the window whose turn is paused.
// The approval window itself has a different webContents, so replies (which
// come from the approval window) never overwrite this.
let opener: WebContents | null = null
let currentToken: string | null = null
/** Whether the verdict path already closed this popup — a bare OS close than
 *  has to cancel the parked request instead. Reset per open. */
let delivered = false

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

export function registerApprovalIpc(): void {
  // Factory: standard chrome + load behaviour; the only approval-specific
  // bit is the closed handler, which both releases the opener's input lock
  // and delivers a reject fallback if the window died without a reply.
  const factory: WindowFactory = (preset, opts) => {
    const win = buildStandardWindow('approval', preset, opts)
    // Alt+F4 / OS close skips the renderer's buttons: send the cancel before the
    // (hideOnClose-hidden) window goes, so the renderer answers deny and the
    // parked turn settles instead of waiting out its deadline.
    win.on('close', () => {
      if (delivered) return
      delivered = true
      if (!win.isDestroyed()) win.webContents.send('approval:cancel')
    })
    win.on('closed', () => {
      // The window is already destroyed here — notify the opener so its input
      // lock releases; the cancel itself had to go out on `close`.
      if (opener && !opener.isDestroyed()) {
        opener.send('approval:closed', { id: 'current' })
      }
    })
    return win
  }
  registerWindow('approval', factory)

  h('approval:open', (e, token: unknown) => {
    delivered = false
    // Capture the opener BEFORE opening the window; the approval window is a
    // separate webContents and the verdict travels over the token channel.
    opener = e.sender
    currentToken = typeof token === 'string' ? token : null
    log.info(`open: opener=${opener.id}`)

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

    const send = (): void => { if (!win.isDestroyed()) win.webContents.send('approval:bind', currentToken) }
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
    else send()
    return true
  })

  h('approval:bind', () => currentToken)
  h('approval:close', () => {
    delivered = true
    if (opener && !opener.isDestroyed()) opener.send('approval:closed', { id: 'current' })
    setImmediate(() => { closeApproval() })
    currentToken = null
    return true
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
