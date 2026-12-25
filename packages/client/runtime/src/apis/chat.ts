import type { AskUserQuestionAnswerItem } from '@lucky/contracts/ask-config.js'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { friendlyErrorMessage, getSessionId } from '@lucky/client-runtime/apis/base.js'
import { classifyErrorMessage, type ErrorCode } from '@lucky/client-runtime/utils/error-codes.js'

/**
 * One chat turn. `resume` continues a paused turn after the user picked an
 * ask option or approved/denied a tool.
 */
export interface ChatRequest {
  message?: string
  resume?: {
    approved?: boolean
    behavior?: 'allow' | 'deny'
    option?: 'allowed-once' | 'allowed-always' | 'rejected'
    destination?: 'userSettings' | 'projectSettings' | 'localSettings' | 'session'
    selected?: number
    custom?: string
    feedback?: string
    /** dsh-user-questions answer items (id-keyed), forwarded verbatim
     *  from the ask window. An empty array is the cancel path; without
     *  this the backend ask resolves with "(no answer)". */
    answers?: AskUserQuestionAnswerItem[]
  }
  system?: string
  signal?: AbortSignal
  /** Target session id. Defaults to the active session from settings; pass
   *  an explicit one when the caller is addressing a non-active session
   *  (e.g. the agent-panel's per-agent thread — each agent owns its own
   *  sessionId, but only one is "active" in settings at any time). The
   *  provider's chat method honours the body's sessionId verbatim, so this is
   *  the single knob that lets a non-pet surface stream into a specific
   *  session without toggling the global active session. */
  sessionId?: string
}

interface EventPayload {
  requestId?: string
  frame?: unknown
  error?: unknown
}

interface RequestGate {
  done: Promise<void>
  stop: () => void
  isSettled: () => boolean
}

interface RequestSocket {
  ready: Promise<void>
  close: () => void
}

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function payloadError(payload: EventPayload): Error {
  return new Error(typeof payload.error === 'string' && payload.error !== '' ? payload.error : 'error')
}

function requestGate(): RequestGate {
  let settled = false
  let resolveDone: () => void = () => undefined
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  return {
    done,
    stop: () => {
      if (settled) return
      settled = true
      resolveDone()
    },
    isSettled: () => settled,
  }
}

function cancelChatRequest(requestId: string): void {
  void invoke('chat.cancel', { requestId }).catch(() => undefined)
}

function bindAbort(signal: AbortSignal | undefined, requestId: string, gate: RequestGate): () => void {
  const onAbort = (): void => {
    cancelChatRequest(requestId)
    gate.stop()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  return onAbort
}

function startRequest(
  call: Promise<unknown>,
  signal: AbortSignal | undefined,
  requestId: string,
  onReject: (error: Error) => void,
): Promise<void> {
  return call.then(
    () => { if (signal?.aborted) cancelChatRequest(requestId) },
    (error: unknown) => { onReject(errorFrom(error)) },
  )
}

function connectRequestSocket(
  sessionId: string,
  signal: AbortSignal | undefined,
  requestId: string,
  onEvent: (event: string, payload: EventPayload) => void,
  onDisconnected?: () => void,
): RequestSocket {
  let closeSocket: () => void = () => undefined
  let rejectReady: (error: Error) => void = () => undefined
  let connected = false
  const ready = new Promise<void>((resolve, reject) => {
    rejectReady = reject
    closeSocket = connectEvents(
      (event, payload) => {
        const p = (payload ?? {}) as EventPayload
        if (p.requestId !== requestId) return
        onEvent(event, p)
      },
      () => undefined,
      signal,
      {
        sessionId,
        onState: (state) => {
          if (state === 'connected' && !connected) {
            connected = true
            resolve()
          } else if (state === 'disconnected' && !connected) {
            rejectReady(new Error('events socket disconnected'))
          } else if (state === 'disconnected') {
            onDisconnected?.()
          }
        },
      },
    )
  })
  return { ready, close: () => { closeSocket() } }
}

/** Deliver a verdict to a parked INLINE turn (subagent / cron / task /
 *  background) that has no stream to consume. `chat.send` on the backend
 *  resolves the parked driver and continues in the background. Non-streaming
 *  on purpose — there is no continuation stream to read. */
export async function resumeParkedTurn(sessionId: string, resume: ChatRequest['resume']): Promise<void> {
  try {
    await invoke('chat.send', { sessionId, resume, stream: false })
  } catch {
    // Best-effort — an unreachable backend leaves the parked turn to its
    // server-side approval timeout rather than hanging the UI.
  }
}

/** One-shot side question (upstream `/btw` parity) — a non-streaming chat turn
 *  to a scratch session whose answer never enters the active thread. The
 *  scratch session keeps the side Q&A out of the main conversation's context. */
export async function askSideQuestion(question: string, scratchSessionId: string): Promise<string> {
  const body = await invoke<{ response?: string }>('chat.send', {
    sessionId: scratchSessionId,
    message: question,
    stream: false,
  })
  return body.response ?? ''
}

/** Follow a session's live wire frames (turns dsh itself starts) until the
 *  signal aborts. Long-lived: each turn is delimited by its own start/finish
 *  frames, and the event socket's own backoff reconnects after a dropped
 *  connection while the backend tap keeps running. */
export async function streamAttachedFrames(
  sessionId: string,
  onFrame: (chunk: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  const requestId = randomUUID()
  const gate = requestGate()
  let streamError: Error | null = null
  const takeError = (): Error | null => streamError
  const fail = (error: Error): void => {
    if (gate.isSettled()) return
    streamError = error
    gate.stop()
  }
  const socket = connectRequestSocket(sessionId, signal, requestId, (event, payload) => {
    if (event === 'chat.frame') {
      onFrame(payload.frame)
    } else if (event === 'chat.error') {
      fail(payloadError(payload))
    } else if (event === 'chat.done') {
      gate.stop()
    }
  })
  const onAbort = bindAbort(signal, requestId, gate)
  if (signal?.aborted) {
    onAbort()
    socket.close()
    return
  }
  try {
    try {
      await Promise.race([socket.ready, gate.done])
    } catch (error) {
      socket.close()
      throw errorFrom(error)
    }
    if (!gate.isSettled()) {
      const started = startRequest(invoke('chat.attach', { requestId, sessionId }), signal, requestId, (error) => {
        if (!gate.isSettled()) fail(error)
      })
      await Promise.race([started, gate.done])
    }
    await gate.done
    const failure = takeError()
    if (failure !== null && !signal?.aborted) throw failure
  } finally {
    signal?.removeEventListener('abort', onAbort)
    socket.close()
  }
}

export async function streamChat(
  req: ChatRequest,
  onToken: (t: string) => void,
  onError: (e: Error) => void,
  onControl?: (chunk: unknown) => void,
): Promise<void> {
  void onToken
  const sid = req.sessionId ?? (await getSessionId())
  const requestId = randomUUID()
  const gate = requestGate()
  const handleError = (error: Error): void => {
    if (gate.isSettled()) return
    onError(error)
    gate.stop()
  }
  const socket = connectRequestSocket(
    sid,
    req.signal,
    requestId,
    (event, payload) => {
      if (event === 'chat.frame') {
        const frame = payload.frame as { type?: string; data?: unknown; error?: unknown } | undefined
        if (frame === undefined) return
        if (frame.type === 'error') {
          const d = frame.data as { content?: string } | undefined
          const friendly = friendlyErrorMessage({ message: d?.content ?? 'error' })
          const error = new Error(friendly) as Error & { code?: ErrorCode }
          error.code = classifyErrorMessage(friendly)
          handleError(error)
          return
        }
        // Bare error envelope — same toast routing as a typed error frame.
        if (typeof frame.error === 'string' && frame.error !== '') {
          handleError(new Error(frame.error))
          return
        }
        try {
          onControl?.(frame)
        } catch (error) {
          if (error instanceof Error) handleError(error)
        }
      } else if (event === 'chat.error') {
        handleError(payloadError(payload))
      } else if (event === 'chat.done') {
        gate.stop()
      }
    },
    () => { handleError(new Error('events socket disconnected')) },
  )
  const onAbort = bindAbort(req.signal, requestId, gate)
  if (req.signal?.aborted) {
    onAbort()
    socket.close()
    return
  }
  try {
    try {
      await Promise.race([socket.ready, gate.done])
    } catch (error) {
      handleError(errorFrom(error))
    }
    if (!gate.isSettled()) {
      const started = startRequest(
        invoke('chat.send', {
          requestId,
          sessionId: sid,
          message: req.message ?? '',
          stream: true,
          ...(req.system ? { system: req.system } : {}),
          ...(req.resume ? { resume: req.resume } : {}),
        }),
        req.signal,
        requestId,
        handleError,
      )
      await Promise.race([started, gate.done])
    }
    await gate.done
  } finally {
    req.signal?.removeEventListener('abort', onAbort)
    socket.close()
  }
}
