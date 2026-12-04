import { errorMessage } from '@lucky/util-core/errors.js'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { attachSessionFrames, invoke, initAgent, isAgentInitialized } from '@lucky/agent/index.js'
import { getEffectiveModelConfig, getGlobalDefaultModel } from '@lucky/providers'
import { sessionConsole } from '../../session-console.js'
import { ChatRequestSchema } from '../../schemas.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('chat-route')

const app = new Hono()

// POST /api/v1/chat — main chat endpoint (streaming + non-streaming + resume)
// The endpoint handles three call shapes through one route:
//   - normal turn:   { sessionId, message, stream?, tools?, system? }
//   - resume turn:   { sessionId, message, resume: { behavior: "allow"|"deny",
//                      option?: "allowed-once"|"allowed-always"|"rejected", feedback?, selected?, custom? } }
// When `resume` is present, the agent continues from its last interrupt
// point (tool approval or ask tool) instead of starting a new turn.
//
// All responses — including validation errors — go through the same
// SSE channel when the client asked for a stream. The renderer's
// fetchEventSource aborts on a non-text/event-stream content-type, so
// falling back to c.json() for errors would silently drop the request
// from the user's perspective; SSE keeps the error visible.
app.post('/', async (c) => {
  const parsed = ChatRequestSchema.safeParse(await c.req.json())
  if (!parsed.success) {
    if (parsed.error.issues.length) log.warn({ issues: parsed.error.issues }, 'chat schema rejected')
    const retry = (await c.req.json().catch(() => ({}))) as { stream?: unknown }
    if (retry.stream === true) {
      return streamSSE(c, async (sse) => {
        await sse.writeSSE({ data: JSON.stringify({ error: 'Invalid request', details: parsed.error.issues }) })
        await sse.writeSSE({ data: '[DONE]' })
      })
    }
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }

  const body = parsed.data
  if (!isAgentInitialized()) await initAgent()

  if (body.stream) {
    return streamSSE(c, async (sse) => {
      // Plumb the client's disconnect through to the LLM fetch — without
      // this, a hanging stream keeps burning the event loop until the
      // provider-side timeout (120s) releases the open connection, and
      // every other request on the same server stalls behind it.
      const controller = new AbortController()
      let closed = false
      /** Opaque read — the abort callback flips the flag outside this flow. */
      const isClosed = (): boolean => closed
      sse.onAbort(() => {
        closed = true
        if (!controller.signal.aborted) controller.abort()
      })
      // Latch to guard writes against a closed controller — Hono doesn't
      // expose a public `closed` flag in this version, so we mirror it
      // through the abort callback plus a write-side catch.
      const safeWriteSSE = async (data: string): Promise<void> => {
        if (isClosed()) return
        try {
          await sse.writeSSE({ data })
        } catch {
          closed = true
        }
      }

      try {
        if (body.cwd) await (await sessionConsole()).setCwd(body.sessionId, body.cwd).catch(() => {})
        const gen = await invoke(body.continue ? '' : body.resume ? '' : body.message, {
          sessionId: body.sessionId,
          streaming: true,
          content: body.content,
          system: body.system,
          signal: controller.signal,
          // No `onChunk` here — `processStream` is a pure generator and the
          // route consumes chunks via `for await` below. Setting onChunk
          // too would double-write every chunk to the SSE stream. Peer
          // chunks emitted by the subagent tool's `forwardChunk` carry
          // `agent` on the StreamChunk so the renderer routes them into
          // per-peer bubbles; that's handled inside `processStream`'s tag().
          ...(body.resume ? { resume: body.resume } : {}),
          ...(body.continue ? { continue: true } : {}),
        })
        // NOTE: keepalive (`: keepalive\n\n` comment frames) was reverted - the
        // manual iter.next() + Promise.race caused chunk loss when the keepalive
        // timer fired (the abandoned iter.next() consumed the next chunk). The
        // simple `for await` loop doesn't have this problem. Keepalive should be
        // re-added with a proper no-chunk watchdog that doesn't abandon pending
        // iterator pulls (e.g. a separate timer that writes comments WITHOUT
        // racing against iter.next()).
        for await (const chunk of gen) {
          if (isClosed()) break
          await safeWriteSSE(JSON.stringify(chunk))
        }
        await safeWriteSSE('[DONE]')
      } catch (e) {
        if (controller.signal.aborted) return // client gone — silence the error
        await safeWriteSSE(JSON.stringify({ error: errorMessage(e) }))
      }
    })
  }

  try {
    // Non-streaming: cap the per-call budget just under the SDK timeout
    // (120 s) so a stuck request can't pin a node waiter indefinitely. If
    // the signal fires we surface a clean 503 instead of the SDK's
    // timeout-shaped error message.
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, 110_000)
    if (body.cwd) await (await sessionConsole()).setCwd(body.sessionId, body.cwd).catch(() => {})
    const response = (await invoke(body.continue ? '' : body.resume ? '' : body.message, {
      sessionId: body.sessionId,
      streaming: false,
      content: body.content,
      system: body.system,
      signal: controller.signal,
      ...(body.resume ? { resume: body.resume } : {}),
    })) as string
    clearTimeout(timer)
    return c.json({ response, sessionId: body.sessionId })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 500)
  }
})

// GET /attach?sessionId= — follow a session's live wire frames without
// starting a turn. A surface that renders turns dsh itself owns (dsh's own
// composer hosted beside the Live2D window) reads this; each turn is
// delimited by its own start/finish frames, and the stream stays open across
// them until the client disconnects.
app.get('/attach', async (c) => {
  const sessionId = c.req.query('sessionId') ?? ''
  if (!sessionId) return c.json({ error: 'sessionId required' }, 400)
  if (!isAgentInitialized()) await initAgent()
  return streamSSE(c, async (sse) => {
    const controller = new AbortController()
    let closed = false
    /** Opaque read — the abort callback flips the flag outside this flow. */
    const isClosed = (): boolean => closed
    sse.onAbort(() => {
      closed = true
      controller.abort()
    })
    try {
      for await (const frame of attachSessionFrames(sessionId, controller.signal)) {
        if (isClosed()) break
        try {
          await sse.writeSSE({ data: JSON.stringify(frame) })
        } catch {
          break
        }
      }
    } finally {
      controller.abort()
    }
  })
})

// GET /api/v1/chat/health — agent + model + db status
app.get('/health', (c) => {
  // dsh's global default (the model an unbound session's turn uses) — read
  // through the one accessor, never a lucky-side copy.
  const modelId = getGlobalDefaultModel()
  const modelInfo = getEffectiveModelConfig(modelId)

  const health = {
    status: 'ok',
    agent: isAgentInitialized(),
    model: modelId,
    modelConfigured: !!modelInfo,
    contextWindow: modelInfo?.model.contextWindow ?? null,
    // Turns run on the dsh host's loop; the legacy per-session checkpoint
    // store is gone, so there is no db stanza to report.
  }

  const allOk = health.agent && health.modelConfigured
  return c.json({ ...health, status: allOk ? 'ok' : 'degraded' }, allOk ? 200 : 503)
})

// The /state/:sessionId checkpoint routes are retired with the checkpoint
// store — the dsh session log is the transcript's source of truth, read
// through the session history endpoints.

// Note: the events stream (cron:result, task:result, …) is now a
// WebSocket endpoint, not an SSE route. See src/api/ws-events.ts — the
// upgrade handler is attached to the HTTP server in server.ts so any
// HTTP-level middleware (CORS, logger, etc.) still applies to the
// upgrade request. Clients connect to
//   ws://<host>:<port>/api/v1/chat/events
// and receive `{ event, data }` text frames.

export default app
