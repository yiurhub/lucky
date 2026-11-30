/** Gateway API — visualization + management data for the console page, and
 *  the webhook / feishu inbound endpoints. The gateway engine (adapters,
 *  dispatch, delivery, logs) lives in the @lucky/dsh-gateway plugin; every
 *  handler here delegates through the `luckyGateway` ctx service, which is
 *  only reachable after the dsh host booted. The feishu callback is verified
 *  inside the plugin before any part of it answers — including the URL
 *  verification challenge — so nothing here is host-independent.
 *
 *  Every `:id` / `platform` here names a gateway *instance* — the config key
 *  in ~/.lucky/gateway.json — not an adapter type, so several instances of one
 *  platform are each addressable. */

import { Hono } from 'hono'
import type { Context as HonoContext } from 'hono'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { setStoredCredential, describeStoredCredential } from '@lucky/dsh-core/credentials.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { getLuckyDir } from '@lucky/home-paths'
import { join } from 'node:path'
import { cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'

/** Resolved gateway secrets, briefly. The dsh credential store's first read is
 *  seconds; the console asks for a slot whenever an instance editor opens, so
 *  one resolve serves the panel until the value is rewritten. */
const credentialCache = new Map<string, { at: number; value: string | null }>()
const CREDENTIAL_CACHE_MS = 30_000
const GATEWAY_FILE = join(getLuckyDir(), 'gateway.json')

/** Structural shape of the @lucky/dsh-gateway ctx service (kept local so the
 *  route layer has no package edge into the plugin). */
interface GatewaySvc {
  status(): unknown
  logs(): unknown
  config(): Promise<unknown>
  updateConfig(cfg: unknown): Promise<void>
  reconnect(instanceId: string): Promise<{ ok: boolean; error?: string }>
  setSessionBinding(instanceId: string, sessionId: string | null): Promise<{ ok: boolean; error?: string }>
  credentialRef(instanceId: string, slot: string): Promise<string | null>
  resetSession(instanceId: string): Promise<{ ok: boolean; error?: string }>
  credentialValue(instanceId: string, slot: string): Promise<string | null>
  send(instanceId: string, content: string, chatId?: string): Promise<{ success: boolean; error?: string; messageId?: string }>
  handleWebhook(c: HonoContext): Promise<Response>
  handleFeishu(c: HonoContext, instanceId?: string): Promise<Response>
}

const app = new Hono()

/** Resolve the gateway plugin service, or null when the host isn't up. */
async function gatewayService(): Promise<GatewaySvc | null> {
  if (!isAgentRuntimeReady()) return null
  try {
    const ctx = await getAgentContext()
    const svc = ctx.get('luckyGateway') as GatewaySvc | undefined
    return svc ?? null
  } catch {
    return null
  }
}

/** Add per-reference credential presence to every instance: a slot with no
 *  stored value is otherwise indistinguishable from one that has one, and the
 *  only symptom is a connect that returns false. Presence only — the read view
 *  of the seam carries no value. */
const credentialPresenceCache = new Map<string, { at: number; configured: boolean }>()

async function withCredentialPresence(cfg: unknown): Promise<unknown> {
  const ctx = await getAgentContext()
  const platforms = (cfg as { platforms?: Record<string, Record<string, unknown>> }).platforms ?? {}
  const decorated = await Promise.all(
    Object.entries(platforms).map(async ([id, entry]) => {
      const refs = Object.values((entry.credentialRefs ?? {}) as Record<string, string>)
      const presence = await Promise.all(
        refs.map(async (ref) => {
          const hit = credentialPresenceCache.get(ref)
          if (hit !== undefined && Date.now() - hit.at < CREDENTIAL_CACHE_MS) return [ref, hit.configured] as const
          const configured = (await describeStoredCredential(ctx, ref)).configured
          credentialPresenceCache.set(ref, { at: Date.now(), configured })
          return [ref, configured] as const
        }),
      )
      return [id, { ...entry, credentialConfigured: Object.fromEntries(presence) }] as const
    }),
  )
  return { ...(cfg as object), platforms: Object.fromEntries(decorated) }
}

// ── Visualization + management endpoints (mounted at /api/v1/gateway/*;
//    the /gateway segment lives on the routes — the sub-app is mounted at
//    /api/v1 so webhook paths below stay unprefixed) ──
/** Body: GatewayStatusSnapshot — `platforms[]` rows are `{id, platform,
 *  state, error?}` (an instance id plus the adapter type running it),
 *  `connected` lists instance ids, `metrics` is keyed by instance id. */
app.get('/gateway/status', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false, platforms: [], connected: [], metrics: {}, logs: [] }, 503)
  return c.json(svc.status())
})

app.get('/gateway/logs', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false, logs: [] }, 503)
  return c.json({ logs: svc.logs() })
})

/** Body: the loaded config in camelCase — `platforms` keyed by instance id,
 *  each entry carrying `platform` (adapter type), `sessionId?`,
 *  `credentialRefs`, and `credentialConfigured` (reference → whether a value
 *  currently resolves, never the value). */
/** Search gateway logs, instances and the service summary. */
app.get('/gateway/search', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false, query: '', total: 0, hits: [] }, 503)
  const query = (c.req.query('q') ?? '').trim()
  const limitRaw = Number(c.req.query('limit') ?? '10')
  const limit = Number.isFinite(limitRaw) ? Math.min(30, Math.max(1, Math.trunc(limitRaw))) : 10
  if (query === '') return c.json({ query, total: 0, hits: [] })
  const q = query.toLowerCase()
  const score = (text: string): number => {
    const lower = text.toLowerCase()
    let n = 0
    let at = lower.indexOf(q)
    while (at >= 0) { n += 1; at = lower.indexOf(q, at + q.length) }
    return n
  }
  const status = svc.status() as {
    available?: boolean
    platforms?: Array<{ id: string; platform: string; state: string; error?: string }>
    connected?: string[]
    metrics?: Record<string, { inbound?: number; outbound?: number; failed?: number }>
  }
  const logs = svc.logs() as Array<{ ts?: number; scope?: string; level?: string; text?: string }>
  const hits: Array<{ kind: 'log' | 'instance' | 'service'; id: string; text: string; source: string; score: number }> = []
  for (const row of logs) {
    const text = row.text ?? ''
    const s = score(text)
    if (s > 0) hits.push({ kind: 'log', id: `${row.ts ?? ''}:${text.slice(0, 24)}`, text, source: row.scope ?? 'log', score: s })
  }
  for (const row of status.platforms ?? []) {
    const text = [row.id, row.platform, row.state, row.error].filter(Boolean).join(' · ')
    const s = score(text)
    if (s > 0) hits.push({ kind: 'instance', id: row.id, text, source: row.platform, score: s })
  }
  const summary = status.available
    ? `网关服务运行中 · ${status.connected?.length ?? 0} 个实例已连接`
    : '网关服务未就绪'
  const serviceScore = score(summary)
  if (serviceScore > 0) hits.push({ kind: 'service', id: 'gateway', text: summary, source: 'gateway', score: serviceScore })
  hits.sort((a, b) => b.score - a.score || a.kind.localeCompare(b.kind))
  return c.json({ query, total: hits.length, hits: hits.slice(0, limit) })
})

app.get('/gateway/config', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = await cachedJsonString('gateway:config', [GATEWAY_FILE], async () =>
    withCredentialPresence(await svc.config()))
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

/** Body: the same document in the on-disk snake_case dialect (the frontend
 *  converts on the way in). Replaces the config and reconnects every instance. */
app.put('/gateway/config', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = (await c.req.json().catch(() => null)) as unknown
  if (!body || typeof body !== 'object') return c.json({ error: 'invalid body' }, 400)
  await svc.updateConfig(body)
  invalidate('gateway:config')
  return c.json({ ok: true, status: svc.status() })
})

/** `:id` is the instance id. 200 `{ok:true}` / 502 `{error}`. */
app.post('/gateway/platforms/:id/reconnect', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const result = await svc.reconnect(c.req.param('id'))
  return result.ok ? c.json({ ok: true }) : c.json({ error: result.error ?? 'reconnect failed' }, 502)
})

/** Body: `{sessionId: string | null}` — the session this instance drives, or
 *  null to clear the binding, so the next conversation creates its own session.
 *  Persisted to the instance's config; nothing reconnects. 200 `{ok:true}` /
 *  502 `{error}`. */
app.put('/gateway/platforms/:id/session', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: string | null }
  const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : null
  const result = await svc.setSessionBinding(c.req.param('id'), sessionId)
  return result.ok ? c.json({ ok: true }) : c.json({ error: result.error ?? 'binding failed' }, 502)
})

/** Body: `{value}` — write the secret the instance's `:slot` references. The
 *  reference comes from the instance's own config: the declared one, or the one
 *  its id derives for a slot its file predates (the plugin declares it on the
 *  write). A slot the instance's platform does not take is refused rather than
 *  written under a name nothing reads. 200 `{ok:true}` / 400 / 502 / 503. */
app.put('/gateway/platforms/:id/credentials/:slot', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = (await c.req.json().catch(() => ({}))) as { value?: unknown }
  if (typeof body.value !== 'string' || !body.value) return c.json({ error: 'value required' }, 400)
  const instanceId = c.req.param('id')
  const slot = c.req.param('slot')
  const ref = await svc.credentialRef(instanceId, slot)
  if (!ref) {
    return c.json({ error: `instance "${instanceId}" has no "${slot}" credential slot` }, 400)
  }
  try {
    await setStoredCredential(await getAgentContext(), ref, body.value)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
  credentialCache.delete(`${instanceId} ${slot}`)
  credentialPresenceCache.delete(ref)
  invalidate('gateway:config')
  return c.json({ ok: true })
})

/** `:slot` — the value the instance's secret slot resolves to, read through the
 *  host credential seam, so a console field shows the secret that is actually
 *  stored (the whole point of the write above being verifiable). `{value:null}`
 *  while nothing is stored; a slot the instance's platform does not take, and
 *  an instance the config lacks, are both null. 200 / 502 `{error}` / 503. */
app.get('/gateway/platforms/:id/credentials/:slot', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const instanceId = c.req.param('id')
  const slot = c.req.param('slot')
  const key = `${instanceId} ${slot}`
  const hit = credentialCache.get(key)
  if (hit !== undefined && Date.now() - hit.at < CREDENTIAL_CACHE_MS) {
    return c.json({ value: hit.value })
  }
  try {
    const value = await svc.credentialValue(instanceId, slot)
    credentialCache.set(key, { at: Date.now(), value })
    return c.json({ value })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

/** Body: `{text, chatId?}` — push one message into the instance's
 *  conversation, with no inbound message to answer. Defaults to the chat the
 *  instance last talked to, else its configured home channel; media references
 *  in `text` (`MEDIA:<path>`, markdown, a bare path) ride the platform's media
 *  API where the adapter carries files.
 *  200 `{ok:true}` / 400 / 502 `{error}` / 503. */
app.post('/gateway/platforms/:id/send', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; chatId?: unknown }
  const text = typeof body.text === 'string' ? body.text : ''
  if (!text.trim()) return c.json({ error: 'text required' }, 400)
  const chatId = typeof body.chatId === 'string' && body.chatId ? body.chatId : undefined
  const result = await svc.send(c.req.param('id'), text, chatId)
  return result.success
    ? c.json({ ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) })
    : c.json({ error: result.error ?? 'send failed' }, 502)
})

/** Body: `{platform}` — names the instance. Clears the instance's session
 *  binding, so the next inbound message creates a session through dsh's own
 *  seam; nothing is archived. */
app.post('/gateway/sessions/reset', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ available: false }, 503)
  const body = (await c.req.json().catch(() => ({}))) as { platform?: string }
  if (!body.platform) return c.json({ error: 'platform required' }, 400)
  const result = await svc.resetSession(body.platform)
  return result.ok ? c.json({ ok: true }) : c.json({ error: result.error ?? 'reset failed' }, 502)
})

// ── Inbound endpoints (mounted at /api/v1/webhook/* + /api/v1/feishu/webhook) ──
/** Generic configured webhook routes — delegated to the plugin's webhook
 *  router (HMAC validation + prompt template live in the engine). Routes from
 *  every enabled webhook instance are merged; each keeps its own instance. */
app.all('/webhook/*', async (c) => {
  const svc = await gatewayService()
  if (!svc) return c.json({ error: 'gateway unavailable' }, 503)
  return svc.handleWebhook(c as HonoContext)
})

/** Feishu callback (Hermes feishu webhook parity). The handler verifies the
 *  callback before answering anything — including the URL-verification
 *  challenge, which is not echoed back to an unauthenticated caller. A setup
 *  with one feishu instance needs no id in the URL. */
const feishuCallback = async (c: HonoContext, instanceId?: string): Promise<Response> => {
  const svc = await gatewayService()
  if (!svc) return c.json({ error: 'gateway unavailable' }, 503)
  return svc.handleFeishu(c, instanceId)
}

app.post('/feishu/webhook', c => feishuCallback(c))
app.post('/feishu/:instance/webhook', c => feishuCallback(c, c.req.param('instance')))

export default app
