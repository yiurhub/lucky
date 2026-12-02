import { errorMessage } from '@lucky/util-core/errors.js'
/** OpenAI-compatible API surface — Hermes `api_server.py` parity.
 *  Mounts `/v1/chat/completions` so any OpenAI client (open-webui, libs,
 *  curl) can drive the agent without learning lucky's private `/api/v1/chat`
 *  shape. Streaming maps the agent's token chunks onto OpenAI delta frames
 *  (`data: {choices:[{delta:{content}}]}` + `data: [DONE]`); non-streaming
 *  returns a single `chat.completion` object.
 *
 *  Auth: when `LUCKY_API_KEY` is set in the environment, requests must carry
 *  `Authorization: Bearer <key>` (Hermes `_check_auth`: no key configured →
 *  open by default). The session is taken from the `x-session-id` header
 *  (or `extra_body.session`), defaulting to "openai". */
import { join } from 'path'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { invoke, initAgent, isAgentInitialized, type IResponseMessage } from '@lucky/agent/index.js'
import { frameText } from '@lucky/agent/wire.js'
import { getLuckyDir } from '@lucky/home-paths'
import logger from '@lucky/util-core/logger.js'

const log = logger('openai-route')
const app = new Hono()

interface OpenAIMessage {
  role: string
  content?: unknown
}

/** The configured bearer token (env only — no over-config). Empty → open. */
function apiKey(): string | undefined {
  return process.env.LUCKY_API_KEY || undefined
}

/** One message's text — a bare string, or an OpenAI content-part array. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return (content as unknown[]).map(b => (typeof b === 'string' ? b : ((b as { text?: string }).text ?? ''))).join('')
  }
  return ''
}

/** Drain prose from one stream frame — the `content` frame's data is a bare
 *  string, `{content}` or a dsh part list (only its text blocks are prose). */
function chunkText(chunk: IResponseMessage): string {
  return chunk.type === 'content' ? frameText(chunk.data) : ''
}

/** `invoke` is typed as a string-or-generator union that a `streaming: true`
 *  request always resolves to the generator half of; a string here is a
 *  driver bug, so it fails loud instead of streaming nothing. */
async function openStream(prompt: string, sessionId: string): Promise<AsyncGenerator<IResponseMessage>> {
  const result = await invoke(prompt, { sessionId, streaming: true, unattended: false })
  if (typeof result === 'string') throw new Error('invoke returned a string for a streaming request')
  return result
}

/** Bearer auth gate — Hermes `_check_auth` parity (api_server.py:1717-1749). */
app.use('*', async (c, next) => {
  const key = apiKey()
  if (!key) return next()
  const auth = c.req.header('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (token !== key) {
    return c.json(
      { error: { message: 'Invalid or missing API key', type: 'gateway_auth_error', code: 'gateway_auth_failed' } },
      401,
    )
  }
  return next()
})

app.post('/v1/chat/completions', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: string
    messages?: OpenAIMessage[]
    stream?: boolean
    extra_body?: { session?: string }
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return c.json(
      {
        error: {
          message: 'messages is required and must be non-empty',
          type: 'invalid_request_error',
          param: 'messages',
        },
      },
      400,
    )
  }
  if (!isAgentInitialized()) await initAgent()

  const sessionId = (body.extra_body?.session ?? c.req.header('x-session-id') ?? 'openai').slice(0, 128)
  const lastUser = [...body.messages].reverse().find(m => m.role === 'user')
  const prompt = contentText(lastUser?.content)
  const completionId = `chatcmpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const created = Math.floor(Date.now() / 1000)

  if (body.stream) {
    return streamSSE(c, async (sse) => {
      const controller = new AbortController()
      let closed = false
      /** Opaque read — control flow cannot narrow the flag the abort callback sets. */
      const isClosed = (): boolean => closed
      sse.onAbort(() => {
        closed = true
        if (!controller.signal.aborted) controller.abort()
      })
      const safeWrite = async (data: string): Promise<void> => {
        if (isClosed()) return
        try {
          await sse.writeSSE({ data })
        } catch {
          closed = true
        }
      }
      // role delta opens the stream (OpenAI sends {role:"assistant"} first).
      await safeWrite(
        JSON.stringify({
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: body.model ?? 'lucky',
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
        }),
      )
      try {
        const gen = await openStream(prompt, sessionId)
        for await (const chunk of gen) {
          if (isClosed()) break
          const text = chunkText(chunk)
          if (text) {
            await safeWrite(
              JSON.stringify({
                id: completionId,
                object: 'chat.completion.chunk',
                created,
                model: body.model ?? 'lucky',
                choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
              }),
            )
          }
        }
        await safeWrite(
          JSON.stringify({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model: body.model ?? 'lucky',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          }),
        )
      } catch (e) {
        log.error({ err: errorMessage(e), sessionId }, 'openai stream failed')
        await safeWrite(
          JSON.stringify({
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model: body.model ?? 'lucky',
            choices: [{ index: 0, delta: { content: `\n[error: ${errorMessage(e)}]` }, finish_reason: 'stop' }],
          }),
        )
      } finally {
        await safeWrite('[DONE]')
      }
    })
  }

  // Non-streaming: drain to text, return one completion object.
  let text = ''
  try {
    const gen = await openStream(prompt, sessionId)
    for await (const chunk of gen) {
      text += chunkText(chunk)
    }
  } catch (e) {
    return c.json({ error: { message: errorMessage(e), type: 'internal_error' } }, 500)
  }
  return c.json({
    id: completionId,
    object: 'chat.completion',
    created,
    model: body.model ?? 'lucky',
    choices: [{ index: 0, message: { role: 'assistant', content: text || '(no response)' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  })
})

/** OpenAI Responses API (`/v1/responses`) — Hermes `api_server.py` parity.
 *  Streams the typed event sequence OpenAI Responses clients expect:
 *  `response.created` → `response.output_text.delta`* →
 *  `response.output_text.done` → `response.completed`. Non-stream returns a
 *  single `response` object with the output text. `input` accepts either a
 *  string or the OpenAI input-item array; the last user item is the prompt. */
/** One OpenAI Responses input item (only the fields the prompt picker reads). */
interface ResponsesInputItem {
  role?: string
  type?: string
  content?: unknown
}

function lastUserPromptFromInput(input: unknown): string {
  if (typeof input === 'string') return input
  if (Array.isArray(input)) {
    const lastUser = [...(input as ResponsesInputItem[])]
      .reverse()
      .find(it => it.role === 'user' || (it.type === 'message' && it.role === 'user'))
    return contentText(lastUser?.content)
  }
  return ''
}

app.post('/v1/responses', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: string
    input?: unknown
    stream?: boolean
    extra_body?: { session?: string }
  }
  const prompt = lastUserPromptFromInput(body.input)
  if (!prompt) {
    return c.json({ error: { message: 'input is required', type: 'invalid_request_error', param: 'input' } }, 400)
  }
  if (!isAgentInitialized()) await initAgent()
  const sessionId = (body.extra_body?.session ?? c.req.header('x-session-id') ?? 'openai').slice(0, 128)
  const responseId = `resp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const created = Math.floor(Date.now() / 1000)
  const model = body.model ?? 'lucky'

  if (body.stream) {
    return streamSSE(c, async (sse) => {
      const controller = new AbortController()
      let closed = false
      /** Opaque read — control flow cannot narrow the flag the abort callback sets. */
      const isClosed = (): boolean => closed
      sse.onAbort(() => {
        closed = true
        if (!controller.signal.aborted) controller.abort()
      })
      const safeWrite = async (event: string, data: unknown): Promise<void> => {
        if (isClosed()) return
        try {
          await sse.writeSSE({ event, data: JSON.stringify(data) })
        } catch {
          closed = true
        }
      }
      await safeWrite('response.created', {
        type: 'response.created',
        response: { id: responseId, object: 'response', created_at: created, status: 'in_progress', model },
      })
      let full = ''
      try {
        const gen = await openStream(prompt, sessionId)
        for await (const chunk of gen) {
          if (isClosed()) break
          const text = chunkText(chunk)
          if (text) {
            full += text
            await safeWrite('response.output_text.delta', {
              type: 'response.output_text.delta',
              item_id: responseId,
              output_index: 0,
              content_index: 0,
              delta: text,
            })
          }
        }
        await safeWrite('response.output_text.done', {
          type: 'response.output_text.done',
          item_id: responseId,
          output_index: 0,
          content_index: 0,
          text: full,
        })
        await safeWrite('response.completed', {
          type: 'response.completed',
          response: {
            id: responseId,
            object: 'response',
            created_at: created,
            status: 'completed',
            model,
            output: [
              {
                id: `${responseId}_0`,
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [{ type: 'output_text', text: full || '(no response)' }],
              },
            ],
          },
        })
      } catch (e) {
        log.error({ err: errorMessage(e), sessionId }, 'openai responses stream failed')
        await safeWrite('response.failed', {
          type: 'response.failed',
          response: { id: responseId, status: 'failed', error: { message: errorMessage(e) } },
        })
      } finally {
        await safeWrite('done', '[DONE]')
      }
    })
  }

  // Non-streaming: drain to text, return one response object.
  let text = ''
  try {
    const gen = await openStream(prompt, sessionId)
    for await (const chunk of gen) {
      text += chunkText(chunk)
    }
  } catch (e) {
    return c.json({ error: { message: errorMessage(e), type: 'internal_error' } }, 500)
  }
  return c.json({
    id: responseId,
    object: 'response',
    created_at: created,
    status: 'completed',
    model,
    output: [
      {
        id: `${responseId}_0`,
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: text || '(no response)' }],
      },
    ],
  })
})

/** OpenAI models listing — minimal shape so clients that probe /v1/models
 *  before chatting don't 404. Returns the configured primary model. */
app.get('/v1/models', async (c) => {
  let id = 'lucky'
  try {
    // dsh's global default, read through the one accessor — the id this
    // OpenAI-compatible surface advertises is the model a turn would use.
    const { getGlobalDefaultModel } = await import('@lucky/providers')
    id = getGlobalDefaultModel().split('/').pop() || id
  } catch { /* host still booting — the placeholder stands */ }
  return c.json({ object: 'list', data: [{ id, object: 'model', created: 0, owned_by: 'lucky' }] })
})

export const openaiRouter = app
void getLuckyDir
void join
void createHash
