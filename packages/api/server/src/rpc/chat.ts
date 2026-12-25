/** Chat turn methods behind the client RPC surface: a turn or a session frame
 *  tap runs as a background loop that publishes wire frames on the bus, and
 *  the client's event socket reassembles them by requestId. `stream: false`
 *  runs a one-shot turn and returns its text. */
import { errorMessage } from '@lucky/util-core/errors.js'
import { attachSessionFrames, invoke, initAgent, isAgentInitialized } from '@lucky/agent/index.js'
import { dispatch, EVENTS } from '@lucky/events'
import { sessionConsole } from '@lucky/api-server/session-console.js'
import { ChatRequestSchema } from '@lucky/api-server/schemas.js'

type Handler = (input: Record<string, unknown>) => unknown
type ChatRequest = ReturnType<typeof ChatRequestSchema.parse>

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

/** In-flight streaming requests by requestId, so `chat.cancel` aborts the turn
 *  (or detaches the session frame tap) through the same signal. */
const active = new Map<string, AbortController>()

function invokeFor(body: ChatRequest, signal: AbortSignal, streaming: boolean) {
  return invoke(body.continue ? '' : body.resume ? '' : body.message, {
    sessionId: body.sessionId,
    streaming,
    content: body.content,
    system: body.system,
    signal,
    ...(body.resume ? { resume: body.resume } : {}),
    ...(body.continue ? { continue: true } : {}),
  })
}

const chat: Record<string, Handler> = {
  /** Start a turn. Streaming (the default) answers `{ requestId, sessionId }`
   *  and publishes frames; `stream: false` resolves `{ response, sessionId }`. */
  async send(input) {
    const parsed = ChatRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const body = parsed.data
    if (!isAgentInitialized()) await initAgent()
    const requestId = str(input.requestId)

    if (body.stream === false) {
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, 110_000)
      try {
        if (body.cwd) await (await sessionConsole()).setCwd(body.sessionId, body.cwd).catch(() => {})
        const response = (await invokeFor(body, controller.signal, false)) as string
        return { response, sessionId: body.sessionId }
      } finally {
        clearTimeout(timer)
      }
    }

    if (requestId === '') throw new Error('Invalid request')
    if (active.has(requestId)) throw new Error('request already active')
    const controller = new AbortController()
    active.set(requestId, controller)
    const emit = (event: string, payload: Record<string, unknown>): void => {
      dispatch(event, { requestId, sessionId: body.sessionId, ...payload })
    }
    void (async () => {
      let failed = false
      try {
        if (body.cwd) await (await sessionConsole()).setCwd(body.sessionId, body.cwd).catch(() => {})
        const result = await invokeFor(body, controller.signal, true)
        if (typeof result === 'string') {
          emit(EVENTS.CHAT_FRAME, { frame: result })
        } else {
          for await (const frame of result) {
            if (controller.signal.aborted) break
            emit(EVENTS.CHAT_FRAME, { frame })
          }
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          failed = true
          emit(EVENTS.CHAT_ERROR, { error: errorMessage(e) })
        }
      } finally {
        active.delete(requestId)
        if (!failed) emit(EVENTS.CHAT_DONE, {})
      }
    })()
    return { requestId, sessionId: body.sessionId }
  },

  /** Follow a session's live wire frames without starting a turn. */
  async attach(input) {
    const requestId = str(input.requestId)
    const sessionId = str(input.sessionId)
    if (requestId === '' || sessionId === '') throw new Error('Invalid request')
    if (active.has(requestId)) throw new Error('request already active')
    if (!isAgentInitialized()) await initAgent()
    const controller = new AbortController()
    active.set(requestId, controller)
    const emit = (event: string, payload: Record<string, unknown>): void => {
      dispatch(event, { requestId, sessionId, ...payload })
    }
    void (async () => {
      let failed = false
      try {
        for await (const frame of attachSessionFrames(sessionId, controller.signal)) {
          if (controller.signal.aborted) break
          emit(EVENTS.CHAT_FRAME, { frame })
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          failed = true
          emit(EVENTS.CHAT_ERROR, { error: errorMessage(e) })
        }
      } finally {
        active.delete(requestId)
        if (!failed) emit(EVENTS.CHAT_DONE, {})
      }
    })()
    return { requestId, sessionId }
  },

  /** Abort an active turn or session frame tap. */
  cancel(input) {
    const requestId = str(input.requestId)
    const controller = active.get(requestId)
    if (controller === undefined) return { ok: false }
    controller.abort()
    active.delete(requestId)
    return { ok: true }
  },
}

export const handlers: Record<string, Handler> = Object.fromEntries(
  Object.entries(chat).map(([method, handler]) => [`chat.${method}`, handler]),
)
