import { bubble } from './bubble-api'
import { AskAnyRequestSchema } from '@lucky/contracts/ask-config.js'
import { bus } from './event-bus'
import { shell } from '@lucky/client-runtime/host.js'
import { approvalRequest } from './approval-channel.js'
import { askRequest } from './ask-channel.js'
import createLog from '@lucky/client-runtime/logging.js'
import type { AskAnyRequest } from '@lucky/contracts/ask-config.js'
import { t } from '@lucky/client-runtime/locales.js'

const log = createLog('events')

// Frontend side of the `/ws` WebSocket stream. The backend forwards
// every event the bus fires, so this dispatcher routes by event name. Override
// per-event routing via `registerHandler` without touching this file.

export type EventHandler = (event: string, payload: unknown) => void

/** One parked approval entry off `approval.pending` — the fields the
 *  approval / ask windows read; every value arrives unvalidated. */
interface PendingApproval {
  toolName?: unknown
  args?: unknown
  arguments?: unknown
  reason?: unknown
  callId?: unknown
  sandbox?: unknown
  preset?: unknown
  diff?: unknown
}

// Session id of the last `approval:pending` bus event (subagent / cron / task /
// background approval). Consumed exactly once by the pet's `approval:verdict`
// handler so the verdict resumes the PARKED session, not the pet's active one.
let pendingApprovalSession: string | null = null

export function takePendingApprovalSession(): string | null {
  const sid = pendingApprovalSession
  pendingApprovalSession = null
  return sid
}

const registry = new Map<string, EventHandler>()

function extractText(payload: unknown): string {
  if (typeof payload === 'string') return payload
  if (payload && typeof payload === 'object') {
    const p = payload as Record<string, unknown>
    // Flat shape: { text: "..." } — the backend's preferred consumer format.
    if (typeof p.text === 'string') return p.text
    // Rich shape: { assistantMsg: { content: "..." } } — the nested form
    // live2d falls back to for backward compatibility.
    const am = p.assistantMsg as { content?: unknown } | undefined
    if (am && typeof am.content === 'string') return am.content
  }
  return ''
}

function defaultHandler(event: string, payload: unknown): void {
  // Hermes tui_gateway dotted event names (gateway envelope parity).
  if (event === 'compaction.done') {
    const p = (payload ?? {}) as { sessionId?: unknown; summary?: unknown; before?: unknown; after?: unknown }
    // Stats on the Sessions panel are now stale; refresh the affected card.
    if (typeof p.sessionId === 'string' && p.sessionId) {
      window.dispatchEvent(new CustomEvent('sessions:refresh', { detail: { sessionId: p.sessionId } }))
    }
    // Toast — progress bar + full summary after compression. Two phases:
    // 1. "running" toast with animated progress bar (fills over ~8s)
    // 2. "done" toast replaces it with the full summary (stays until dismissed)
    const before = p.before
    const after = p.after
    const summary = typeof p.summary === 'string' ? p.summary.trim() : ''
    const head =
      typeof before === 'number' && typeof after === 'number'
        ? t('compaction.withCount', { before, after })
        : t('compaction.done')
    // Phase 1: animated progress toast
    bus.emit('ui:toast', {
      text: t('compaction.progress', { head }),
      durationMs: 0, // 0 = persistent until replaced
      id: 'compaction-progress',
      kind: 'compaction-progress',
    })
    // Phase 2: after 1.2s, replace with full summary
    window.setTimeout(() => {
      const detail = summary
        ? t('compaction.summary', { head, summary: summary.length > 200 ? summary.slice(0, 200) + '…' : summary })
        : head
      bus.emit('ui:toast', {
        text: detail,
        durationMs: 8000,
        id: 'compaction-progress', // same id = replaces the previous toast
        kind: 'compaction-done',
        summary,
      })
    }, 1200)
    return
  }
  if (event === 'cron.result' || event === 'task.result') {
    // Inject as a display-only notice bubble; empty payload is dropped
    // silently and no turn boundary is emitted (the notice channel owns its
    // own lifetime and never ends an active turn).
    const text = extractText(payload)
    if (text) bubble.show(text, 'text', { speak: false })
    return
  }
  if (event === 'agent.done') {
    // Background agent (send_message / subagent run_in_background) settled —
    // CC `<task-notification>` parity. The result was also written into the
    // parent session; surface it as a bubble so the completion is visible
    // without a reload.
    const p = (payload ?? {}) as { agentName?: unknown; result?: unknown; error?: unknown }
    const name = typeof p.agentName === 'string' ? p.agentName : 'agent'
    const result = typeof p.result === 'string' ? p.result : ''
    const error = typeof p.error === 'string' ? p.error : ''
    const text = error
      ? `[background agent @${name} failed]\n${error}`
      : result
        ? `[background agent @${name} completed]\n${result}`
        : `[background agent @${name} completed]`
    if (text) bubble.show(text, 'text', { speak: false })
    return
  }
  if (event === 'approval.pending') {
    // A turn with no live chat stream parked on a tool approval (subagent /
    // cron / task / background). Open the approval OS window and remember the
    // session so the verdict (approval:verdict / ask:reply) resumes THAT
    // parked turn — not the pet's active session. The sequential gate parks
    // one at a time, so the first non-ask entry is the decision; an all-ask
    // batch routes to the ask window instead.
    const p = (payload ?? {}) as { sessionId?: unknown; approvals?: unknown[] } | null
    const sid = typeof p?.sessionId === 'string' ? p.sessionId : null
    const approvals: PendingApproval[] = Array.isArray(p?.approvals) ? (p.approvals as PendingApproval[]) : []
    const first = approvals.find(a => a.toolName !== 'ask') ?? approvals.at(0)
    if (!sid || !first) return
    pendingApprovalSession = sid
    if (first.toolName === 'ask') {
      const parsed = AskAnyRequestSchema.safeParse(first.args ?? {})
      if (!parsed.success) {
        log.warn({ issue: parsed.error.issues[0]?.message }, 'ask args invalid')
        return
      }
      const body = JSON.parse(JSON.stringify(parsed.data)) as AskAnyRequest
      const askToken = askRequest(body)
      void shell?.ask.open(askToken).catch((e: unknown) => {
        log.warn({ err: e }, 'ask open failed')
      })
      return
    }
    // dsh-user-approval shape; older frames carry the arguments under `args`.
    const approval = {
      toolName: typeof first.toolName === 'string' ? first.toolName : 'tool',
      arguments: first.arguments ?? first.args,
      callId: typeof first.callId === 'string' ? first.callId : undefined,
      sandbox: typeof first.sandbox === 'string' ? first.sandbox : undefined,
      preset: typeof first.preset === 'string' ? first.preset : undefined,
      reason: typeof first.reason === 'string' ? first.reason : '',
      diff: typeof first.diff === 'string' ? first.diff : undefined,
    }
    const approvalToken = approvalRequest(approval)
    void shell?.approval.open(approvalToken).catch((e: unknown) => {
      log.warn({ err: e }, 'open failed')
    })
    return
  }
}

/** Dispatch one server-pushed event. Called by the windows' event-socket
 *  consumer for every event the backend sends. */
export function dispatchServerEvent(event: string, payload: unknown): void {
  const fn = registry.get(event) ?? registry.get('*')
  if (fn) fn(event, payload)
  else defaultHandler(event, payload)
}

/** Register / replace a handler for a specific event name. Pass `null`
 *  to drop a previously-registered handler (the default takes over). */
export function registerHandler(event: string, fn: EventHandler | null): void {
  if (fn) registry.set(event, fn)
  else registry.delete(event)
}

/** Register a catch-all handler invoked for events with no specific
 *  registration. The default is `null` (each event falls through to
 *  `defaultHandler`). */
export function setAnyEventHandler(fn: EventHandler | null): void {
  if (fn) registry.set('*', fn)
  else registry.delete('*')
}
