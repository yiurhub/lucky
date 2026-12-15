// Single source of truth for the tool-approval interrupt surface — the
// independent OS window (sibling of the ask window) that opens whenever an
// LLM tool call pauses for a human decision. Main (window factory + IPC
// validation + opener tracking) and the approval window renderer both
// import these schemas so the wire shape can't drift between the two.
//
// The window reuses the renderer's shared `--lucky-*` palette — no
// approval-local colours live here. Only the IPC payload contracts and the
// window geometry (kept here so WINDOW_PRESETS.approval and the renderer
// agree on size) are owned by this module.

import { z } from 'zod'

// ─── IPC payload validation ────────────────────────────────────────────

/** Wire shape: opener (pet chat or agents panel) → main → approval window.
 *  dsh-user-approval parity: the loop's ApprovalRequest carries the tool
 *  name, its opaque `arguments`, and the sandbox × preset context that
 *  produced the gate; main Zod-validates before the window ever reads it.
 *  `arguments` is opaque (`unknown`) — the window pretty-prints it, it
 *  never executes it. */
export const ApprovalRequestSchema = z.object({
  toolName: z.string().min(1, 'toolName required'),
  arguments: z.unknown().optional(),
  callId: z.string().optional(),
  sandbox: z.string().optional(),
  preset: z.string().optional(),
  reason: z.string().default(''),
  diff: z.string().optional(),
})
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>

export type ApprovalOption = 'allowed-once' | 'allowed-always' | 'rejected'
export type ApprovalDestination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session'

/** Wire shape: approval window → main → opener. The verdict names are dsh's own
 *  approval decisions — `allowed-once` and `rejected` — plus `allowed-always`,
 *  the extension whose verdict persists a rule; the window emits the intent
 *  (behavior + option + destination) and the backend materializes the ruleValue
 *  + persists it — allowed-always → localSettings by default (CC's "don't ask
 *  again" never writes the hand-edited project/user layers). Closing without
 *  picking is encoded as `{ behavior: 'deny' }` so the agent never hangs waiting
 *  for a decision. */
export const ApprovalReplySchema = z.object({
  behavior: z.enum(['allow', 'deny']),
  option: z.enum(['allowed-once', 'allowed-always', 'rejected']).optional(),
  destination: z.enum(['userSettings', 'projectSettings', 'localSettings', 'session']).optional(),
  feedback: z.string().max(2_000).optional(),
})
export type ApprovalReply = z.infer<typeof ApprovalReplySchema>

// ─── Window geometry ───────────────────────────────────────────────────

/** Size + chrome of the approval OS window. The window auto-sizes to its
 *  content (the renderer measures and asks main to resize via
 *  `approval:resize`, mirroring flyout:resize) — `width`/`height` here are
 *  the ask-window geometry (460×540), and `minWidth`/`minHeight` the floor
 *  it can't go below, so a decision dialog never renders smaller than the
 *  ask sibling. The window only grows from here, for tall diffs. Derived
 *  into WINDOW_PRESETS.approval so the main factory and this config never
 *  disagree. `alwaysOnTop: 'modal-panel'` wins against the bubble overlay
 *  and the pet window, which is what a pending decision needs. */
export const APPROVAL_DEFAULTS = {
  window: {
    width: 460,
    height: 540,
    minWidth: 460,
    minHeight: 540,
    title: '审批',
    alwaysOnTop: 'modal-panel' as const,
    chrome: 'frameless' as const,
  },
} as const
