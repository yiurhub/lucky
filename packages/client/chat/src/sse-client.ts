// Chat streaming client. Wraps api-client.streamChat and drives the
// bubble facade + the renderer-side client-tool dispatcher. Bubble
// writes go through `bubble` so this file owns no chat:ai-* bus emits.

import { streamChat } from '@lucky/client-runtime/core/api-client.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { bubble, type BubbleWriter } from '@lucky/client-runtime/events/bubble-api.js'
import { ERROR_CODES, type ErrorCode } from '@lucky/client-runtime/utils/error-codes.js'
import { getErrorCopy } from '@lucky/client-runtime/utils/error-titles.js'
import { AskAnyRequestSchema, type AskAnyRequest, type AskUserQuestionAnswerItem } from '@lucky/contracts/ask-config.js'
import { openShellWindow, shell } from '@lucky/client-runtime/host.js'
import { SPEECH_INTERRUPTED_NOTE, takeSpeechInterrupted } from '@lucky/client-runtime/tts/queue.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('chat')

let activeAbort: AbortController | null = null

/** Set to true when the current SSE stream receives an interrupt chunk.
 *  The pet window's approval:verdict handler reads this to decide whether
 *  the verdict belongs to the pet's own turn — without this guard every
 *  window that receives the broadcast would try to resume, and the first
 *  one to reach the backend pops the parked turn, starving the real owner. */
let lastStreamInterrupted = false
export function wasLastStreamInterrupted(): boolean {
  return lastStreamInterrupted
}

/**
 * Open the OS ask window. Logs the call at debug so a user hitting "ask
 * window doesn't appear" can confirm the trigger fired; absence with debug
 * on means the chunk never matched our detection shape.
 *
 * Raw args come from the agent's interrupt stream and may carry values
 * Electron's structured-clone can't serialise. JSON round-trip strips them
 * while preserving the plain string / string[] / boolean fields we need.
 *
 * Validates against the shared Zod schema: a malformed interrupt chunk
 * is dropped with a warn instead of opening an empty window.
 */
function openAsk(req: AskAnyRequest): void {
  log.debug({ req }, 'open')
  const safe = JSON.parse(JSON.stringify(req)) as AskAnyRequest
  if (shell !== null) void shell.ask.open(safe)
}

/** Optional callback fired after the SSE stream terminates with the
 *  accumulated full text (tool-call reply text, after deduping partial
 *  chunks). */
export type SendMessageOnEnd = (fullText: string) => void | Promise<void>

export interface SendMessageRequest {
  message: string
  onEnd?: SendMessageOnEnd
  system?: string
  /** Target session id. Defaults to the active session in settings; pass an
   *  explicit one to stream into a non-active session. (The agents panel uses
   *  its own `streamAgentMessage` wrapper over the same `/api/v1/chat` SSE
   *  route.) */
  sessionId?: string
  /** Which surface initiated this turn. Drives the chat store's `surface`
   *  field — the pet-overlay push effect in app.tsx only fires when the
   *  pet surface is the producer, so a settings turn never leaks into the
   *  mascot's bubble stack. Defaults to `'pet'` (the pet window is the
   *  original consumer). */
  surface?: 'pet' | 'console'
  /** Resume a paused turn (ask-tool pick, tool approval). */
  resume?: {
    approved?: boolean
    behavior?: 'allow' | 'deny'
    option?: 'allowed-once' | 'allowed-always' | 'rejected'
    destination?: 'userSettings' | 'projectSettings' | 'localSettings' | 'session'
    selected?: number
    custom?: string
    feedback?: string
    /** dsh-user-questions answer items, forwarded verbatim from the ask
     *  window (id-keyed, option labels + optional custom text). An empty
     *  array is the cancel path (the resume is treated as a no-op). */
    answers?: AskUserQuestionAnswerItem[]
  }
}

/** Send a chat turn and stream tokens + control chunks back. */
export async function sendMessage(req: SendMessageRequest): Promise<void> {
  const { message: raw, onEnd, system, resume, sessionId, surface = 'pet' } = req
  // A spoken reply the user cut off mid-sentence: the model never learned it,
  // so this model-bound message carries hermes' note. One-shot, TTL-guarded,
  // and request-local — nothing writes it back to the transcript or storage.
  const message = takeSpeechInterrupted() ? `${SPEECH_INTERRUPTED_NOTE}\n${raw}` : raw
  if (activeAbort) activeAbort.abort()
  const abort = new AbortController()
  activeAbort = abort
  lastStreamInterrupted = false

  // Tag the chat store with the producing surface so the pet-overlay push
  // effect in app.tsx can ignore non-pet turns. Bus listeners that mirror
  // chat:ai-* events into chatState are unaffected — chatState is shared,
  // and the settings Thread still reads its own messages from it.
  bus.emit('chat:set-surface', surface)

  let buffer = ''
  let writer: BubbleWriter | null = null
  // Map of per-agent bubble writers for multi-agent streaming. Backend
  // tags chunks with `agent` when dispatching to peers via subagent tool.
  const agentWriters = new Map<string, BubbleWriter>()
  // upstream tool_group snapshots track tool state server-side; the pet keeps a
  // per-call status map + active set so a snapshot's first sighting opens the
  // tool bubble and the all-done snapshot closes it.
  const toolStatuses = new Map<string, string>()
  const activeToolIds = new Set<string>()
  // Client-side passthrough tools already dispatched this turn — one
  // `client-tool:<name>` emit per call id, so a repeated running frame
  // never re-runs the tool.
  const clientToolsRan = new Set<string>()
  // CC `SystemAPIErrorMessage` parity: live retry countdown timer — the
  // `useInterval` analogue (1s tick) that drives the visible countdown.
  /** Lazily open a bubble; no-op while a writer is live. Re-called on
   *  the first token after a message_start closed the previous bubble. */
  const ensureBubble = (): BubbleWriter => {
    if (!writer) {
      writer = bubble.open()
    }
    return writer
  }
  /** Lazily open a per-agent bubble for peer streaming. */
  const ensureAgentBubble = (agentName: string): BubbleWriter => {
    const existing = agentWriters.get(agentName)
    if (existing) return existing
    const writer = bubble.openAgent(agentName)
    agentWriters.set(agentName, writer)
    return writer
  }
  /** Finalize the current bubble. Tool bubbles share this writer
   *  with the text path so a tool row sits in the same ai bubble it
   *  opened; the next message_start / token / ai-end closes it. */
  const closeBubble = (): void => {
    if (writer) {
      writer.close()
      writer = null
    }
  }
  /** Finalize all per-agent bubbles. */
  const closeAgentBubbles = (): void => {
    for (const [, w] of agentWriters) {
      w.close()
    }
    agentWriters.clear()
  }
  ensureBubble()
  try {
    await streamChat(
      { message, system, resume, sessionId, signal: abort.signal },
      (token) => {
        // ensureBubble() must run before push so the chat store has a
        // fresh empty AI message at the tail of `messages` after a
        // message_start closed the previous bubble — otherwise the
        // overlay (which reads from `messages` only) never shows the
        // new content even though `state.streaming` updated.
        buffer += token
        ensureBubble().push(token)
      },
      (err) => {
        // Title / duration / action all come from the error-codes +
        // error-titles config — adding a new code there picks up everywhere.
        const code: ErrorCode = (err as Error & { code?: ErrorCode }).code ?? ERROR_CODES.UNKNOWN
        const copy = getErrorCopy(code)
        bus.emit('ui:toast', {
          text: `${copy.title}: ${err.message}`,
          durationMs: copy.durationMs,
          onRetry:
            code === ERROR_CODES.AUTH
              ? () => {
                openShellWindow('console')
              }
              : () => void sendMessage({ message, onEnd, system, resume }),
        })
      },
      (chunk) => {
        // The backend now emits upstream IResponseMessage frames natively —
        // content / thinking / tool_group / permission / ask / finish / tips.
        const frame = chunk as {
          type?: string
          data?: unknown
          msg_id?: string
        }
        const asTextData = (d: unknown): { text: string; sender?: string } => {
          if (typeof d === 'string') return { text: d }
          if (
            d &&
            typeof d === 'object' &&
            'content' in d &&
            typeof (d as { content?: unknown }).content === 'string'
          ) {
            const o = d as { content: string; senderName?: string; teammateMessage?: boolean }
            return { text: o.content, sender: o.teammateMessage ? (o.senderName ?? 'peer') : undefined }
          }
          return { text: '' }
        }

        // content — assistant prose. Teammate frames (upstream teammate
        // convention: senderName + teammateMessage in data) go to per-peer
        // bubbles; home-agent text streams into the main bubble.
        if (frame.type === 'content') {
          const { text, sender } = asTextData(frame.data)
          if (!text) return
          if (sender) {
            ensureAgentBubble(sender).push(text)
          } else {
            buffer += text
            ensureBubble().push(text)
          }
          return
        }

        // tool_call — the live per-tool frame (running → completed/error).
        // First sighting opens its tool bubble (chat:tool-start); the
        // completion frame closes it (chat:tool-end). The old tool_group
        // snapshot has no producer on this wire.
        if (frame.type === 'tool_call') {
          const it = frame.data as {
            call_id?: string
            name?: string
            status?: string
            input?: unknown
            args?: unknown
            output?: unknown
            error?: unknown
          }
          const callId = it.call_id ?? ''
          if (!callId) return
          // Result frames can carry `name: ''` — an empty string must not
          // shadow the name the running frame stored, so it reads as
          // absent and the chat store keeps the bubble's last label.
          const name = it.name || undefined
          const status = it.status ?? ''
          if (!toolStatuses.has(callId)) {
            toolStatuses.set(callId, status)
            closeBubble()
            bus.emit('chat:tool-start', { toolName: name ?? 'tool', toolCallId: callId })
          } else if (toolStatuses.get(callId) !== status) {
            toolStatuses.set(callId, status)
          }
          const done = status === 'completed' || status === 'error'
          if (done) {
            activeToolIds.delete(callId)
            bus.emit('chat:tool-end', { toolName: name, toolCallId: callId })
            if (name) bus.emit(`client-tool-end:${name}`, { toolCallId: callId })
          } else {
            activeToolIds.add(callId)
            // Passthrough tools (live2d_expression & co) execute HERE —
            // the backend's tool body only returns a stub. The running
            // frame is the one carrying input, so dispatch once per call.
            if (name && !clientToolsRan.has(callId)) {
              clientToolsRan.add(callId)
              bus.emit(`client-tool:${name}`, { input: it.input ?? it.args })
            }
          }
          return
        }

        // tool_group — a snapshot of every tool in the turn. First sighting of
        // a call opens its tool bubble (chat:tool-start); when every call in a
        // snapshot has finished, close the active tool bubbles (chat:tool-end).
        if (frame.type === 'tool_group') {
          const items = Array.isArray(frame.data) ? frame.data : []
          let anyActive = false
          for (const raw of items) {
            const it = raw as {
              call_id?: string
              name?: string
              status?: string
              input?: unknown
              output?: unknown
              result_display?: unknown
            }
            const callId = it.call_id ?? ''
            const name = it.name ?? 'tool'
            const status = it.status ?? ''
            if (!callId) continue
            if (!toolStatuses.has(callId)) {
              toolStatuses.set(callId, status)
              closeBubble()
              bus.emit('chat:tool-start', { toolName: name, toolCallId: callId })
            } else if (toolStatuses.get(callId) !== status) {
              toolStatuses.set(callId, status)
            }
            const done = status === 'Success' || status === 'Error' || status === 'Canceled'
            if (!done) anyActive = true
            if (done && activeToolIds.has(callId)) {
              activeToolIds.delete(callId)
              bus.emit('chat:tool-end', { toolName: name, toolCallId: callId })
            }
            if (!done) activeToolIds.add(callId)
            void anyActive
          }
          return
        }

        // thinking — raw chain-of-thought reasoning. Each frame carries a
        // `content` delta plus status; deltas stream into the thinking
        // bubble (chat:thinking-token) so the mascot shows the reasoning
        // text live, dsh-message-list style. A status:'done' frame closes
        // the phase; the thought frame's subject remains the label source.
        if (frame.type === 'thinking') {
          const d = frame.data as { content?: string; status?: string } | undefined
          if (d?.status === 'done') bus.emit('chat:thinking-end')
          else {
            bus.emit('chat:thinking-start')
            if (d?.content) bus.emit('chat:thinking-token', d.content)
          }
          return
        }

        // thought — the sendbox phase hint: { subject, description }. The
        // subject is the backend's NATIVE phase label ("Thinking" /
        // "Working" today); it is forwarded verbatim so a community dsh
        // plugin that changes the copy flows through untouched. An empty
        // subject is the turn-end clear signal.
        //
        // SEAM (P1 wire extension): when the backend starts carrying a
        // richer phase label (e.g. dsh's "Deep diving..." copy), populate
        // ThoughtData.subject on the wire — this reducer already renders
        // whatever string lands here; no renderer change needed.
        if (frame.type === 'thought') {
          const d = frame.data as { subject?: string } | undefined
          const subject = typeof d?.subject === 'string' ? d.subject : ''
          if (!subject) bus.emit('chat:thinking-end')
          else {
            // Tool rounds re-emit the hint between calls; keep the phase
            // live rather than flickering a fresh bubble each time.
            bus.emit('chat:thinking-label', subject)
          }
          return
        }

        // start — turn marker stays off the mascot surface (the eager
        // dots bubble covers it).
        if (frame.type === 'start') return

        // tips — surface error/warning lines as one-shot bubbles.
        if (frame.type === 'tips') {
          const d = frame.data as { content?: string; type?: string } | undefined
          if (d?.content && (d.type === 'error' || d.type === 'warning')) {
            bubble.show(d.content)
          }
          return
        }

        // permission — park via the OS approval window. dsh-user-approval
        // parity: the frame carries toolName/arguments + sandbox × preset.
        // Legacy `title`/`description` keys are read as a fallback so the
        // window still renders against the pre-R1 backend.
        if (frame.type === 'permission') {
          lastStreamInterrupted = true
          const conf = frame.data as
            | {
              toolName?: string
              arguments?: unknown
              callId?: string
              sandbox?: string
              preset?: string
              reason?: string
              diff?: string
              call_id?: string
              title?: string
              description?: string
            }
            | undefined
          void shell?.approval
            .open({
              toolName: conf?.toolName ?? conf?.title ?? conf?.call_id ?? 'tool',
              arguments: conf?.arguments ?? (conf?.description ? { description: conf.description } : undefined),
              callId: conf?.callId ?? conf?.call_id,
              sandbox: conf?.sandbox,
              preset: conf?.preset,
              reason: conf?.reason ?? conf?.description ?? '',
              diff: conf?.diff,
            })
            .catch((e: unknown) => { log.warn({ err: e }, 'open failed') })
          return
        }

        // ask — the AskUserQuestion frame opens the OS ask window.
        if (frame.type === 'ask') {
          lastStreamInterrupted = true
          const d = frame.data as { questions?: unknown } | undefined
          const parsed = AskAnyRequestSchema.safeParse({ questions: d?.questions ?? [] })
          if (parsed.success) openAsk(parsed.data)
          else log.warn({ message: parsed.error.issues[0]?.message }, 'frame invalid')
          return
        }
      },
    )
  } catch {
    // ignore — error already toasted
  } finally {
    // Close any in-flight tool bubble so an aborted stream doesn't
    // leave a "🔧 bash…" row stuck on screen.
    closeBubble()
    closeAgentBubbles()
    bubble.done()
    if (onEnd) await onEnd(buffer)
    if (activeAbort === abort) activeAbort = null
  }
}

/**
 * Display-only consumption of frames mirrored from the agents window
 * (agents → pet). Emits the SAME bus events the pet's live path emits, so a
 * mirrored turn renders pixel-identically (text bubbles + tool anime + TTS),
 * without an SSE stream of its own. Approvals are not re-opened — the agents
 * window owns its own park; the pet shows a paused status instead.
 */
/** Mirror turn lifecycle: one ai bubble per turn (ai-start once; ai-token
 *  appends), peers get their own delegate bubbles. Module-level so the state
 *  survives across frames of the same mirrored turn. */
let mirrorBubbleOpen = false
const mirrorDelegateOpen = new Set<string>()

export function feedMirrorEvent(event: { userMessage?: string; chunk?: unknown; end?: boolean; error?: string }): void {
  const ensureBubble = (): void => {
    if (!mirrorBubbleOpen) {
      bus.emit('chat:ai-start')
      mirrorBubbleOpen = true
    }
  }
  const closeMirror = (): void => {
    if (mirrorBubbleOpen) {
      bus.emit('chat:ai-bubble-end')
      mirrorBubbleOpen = false
    }
    for (const agent of mirrorDelegateOpen) bus.emit('chat:delegate-bubble-end', { agent })
    mirrorDelegateOpen.clear()
    bus.emit('chat:ai-end')
  }

  if ('userMessage' in event && event.userMessage) {
    bus.emit('chat:mirror-user', { text: event.userMessage })
    return
  }
  if ('chunk' in event && event.chunk) {
    const frame = event.chunk as { type?: string; data?: unknown }
    if (frame.type === 'content') {
      const d = frame.data as string | { content?: string; senderName?: string; teammateMessage?: boolean } | undefined
      const text = typeof d === 'string' ? d : d?.content
      if (!text) return
      if (d && typeof d === 'object' && d.teammateMessage) {
        const agent = d.senderName ?? 'peer'
        if (!mirrorDelegateOpen.has(agent)) {
          bus.emit('chat:delegate-start', { agent })
          mirrorDelegateOpen.add(agent)
        }
        bus.emit('chat:delegate-token', { agent, text })
      } else {
        ensureBubble()
        bus.emit('chat:ai-token', text)
      }
      return
    }
    // tool_call — the live per-tool frame (running → completed/error);
    // first sighting opens, the completion frame closes.
    if (frame.type === 'tool_call') {
      const it = frame.data as { call_id?: string; name?: string; status?: string }
      if (!it.call_id) return
      // Result frames carry `name: ''` — read as absent so the store keeps
      // the label the start frame stored.
      const name = it.name || undefined
      const done = it.status === 'completed' || it.status === 'error'
      bus.emit(done ? 'chat:tool-end' : 'chat:tool-start', {
        toolName: name ?? (done ? undefined : 'tool'),
        toolCallId: it.call_id,
      })
      return
    }
    if (frame.type === 'tool_group') {
      const items = Array.isArray(frame.data) ? frame.data : []
      for (const raw of items) {
        const it = raw as { call_id?: string; name?: string; status?: string }
        if (!it.call_id) continue
        const done = it.status === 'Success' || it.status === 'Error' || it.status === 'Canceled'
        bus.emit(done ? 'chat:tool-end' : 'chat:tool-start', { toolName: it.name ?? 'tool', toolCallId: it.call_id })
      }
      return
    }
    if (frame.type === 'permission' || frame.type === 'ask') {
      ensureBubble()
      bus.emit('chat:ai-token', frame.type === 'ask' ? '等待回答中…' : '等待审批中…')
      return
    }
    // thinking / thought — same phase routing as the pet's live path,
    // including the reasoning-content deltas that stream into the
    // thinking bubble.
    if (frame.type === 'thinking') {
      const d = frame.data as { content?: string; status?: string } | undefined
      if (d?.status === 'done') bus.emit('chat:thinking-end')
      else {
        bus.emit('chat:thinking-start')
        if (d?.content) bus.emit('chat:thinking-token', d.content)
      }
      return
    }
    if (frame.type === 'thought') {
      const d = frame.data as { subject?: string } | undefined
      const subject = typeof d?.subject === 'string' ? d.subject : ''
      bus.emit(subject ? 'chat:thinking-label' : 'chat:thinking-end', subject)
      return
    }
    if (frame.type === 'tips') {
      const d = frame.data as { content?: string; type?: string } | undefined
      if (d?.content && (d.type === 'error' || d.type === 'warning')) {
        ensureBubble()
        bus.emit('chat:ai-token', d.content)
      }
      return
    }
    return
  }
  if ('end' in event) {
    closeMirror()
    return
  }
  if ('error' in event && event.error) {
    ensureBubble()
    bus.emit('chat:ai-token', event.error)
    closeMirror()
  }
}

export function cancelActive(): void {
  activeAbort?.abort()
  activeAbort = null
  lastStreamInterrupted = false
}
