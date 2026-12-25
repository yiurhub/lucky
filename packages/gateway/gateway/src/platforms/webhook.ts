/** Generic webhook platform — Hermes `gateway/platforms/webhook.py` core-behavior
 *  port: receive POST → HMAC-validate → format prompt → dispatch to the agent
 *  or deliver-only. Route config lives in gateway.json on a webhook instance:
 *  each instance's `extra.routes` holds {path, secret, prompt, events?, deliver?,
 *  deliverOnly?}; `secret` is HMAC-required (set "INSECURE_NO_AUTH" to skip). */
import { createHmac } from 'node:crypto'
import { secretEquals } from '@lucky/gateway/crypto.js'
import { loadGatewayConfig } from '@lucky/gateway/config.js'
import { dispatchInbound, deliver } from '@lucky/gateway/index.js'
import { parseDeliveryTarget, type SessionSource } from '@lucky/gateway/types.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:webhook')

interface WebhookRoute {
  path: string
  secret: string
  prompt: string
  events?: string[]
  deliver?: string
  deliverOnly?: boolean
}

/** Timing-safe HMAC-SHA256 signature comparison (Hermes webhook.py parity). */
function verifyHmac(secret: string, body: string, signature: string | undefined): boolean {
  if (secret === 'INSECURE_NO_AUTH') return true
  if (!signature) return false
  return secretEquals(createHmac('sha256', secret).update(body).digest('hex'), signature.replace(/^sha256=/, ''))
}

/** Format the prompt template with the webhook payload (Hermes `{json}` + dot-path). */
function formatPrompt(template: string, payload: unknown): string {
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  let out = template.replace(/\{json\}/g, () => json)
  if (payload && typeof payload === 'object') {
    out = out.replace(/\{([\w.]+)\}/g, (_, path: string) => {
      const parts = path.split('.')
      let val: unknown = payload
      for (const p of parts) {
        if (val && typeof val === 'object') val = (val as Record<string, unknown>)[p]
        else {
          val = undefined
          break
        }
      }
      if (val === null || val === undefined) return `{${path}}`
      if (typeof val === 'string') return val
      if (typeof val === 'number' || typeof val === 'boolean') return String(val)
      return JSON.stringify(val)
    })
  }
  return out
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

/** Handle one inbound webhook POST against every enabled instance's routes. */
export async function handleWebhookRequest(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'not found' }, 404)
  const pathname = new URL(request.url).pathname
  const cfg = await loadGatewayConfig()
  for (const [instanceId, pcfg] of Object.entries(cfg.platforms)) {
    if (pcfg?.platform !== 'webhook' || !pcfg.enabled) continue
    const routes = Array.isArray(pcfg.extra.routes) ? (pcfg.extra.routes as WebhookRoute[]) : []
    for (const route of routes) {
      if (!route.path || !route.secret || !route.prompt) {
        log.warn({ route: route.path }, 'webhook route missing path/secret/prompt — skipped')
        continue
      }
      const fullPath = `/hooks/webhook/${route.path.replace(/^\//, '')}`
      if (fullPath !== pathname) continue
      const body = await request.text()
      const sig =
        request.headers.get('x-webhook-signature') ??
        request.headers.get('x-hub-signature-256') ??
        request.headers.get('x-webhook-signature-v2')
      if (!verifyHmac(route.secret, body, sig ?? undefined)) return json({ error: 'invalid signature' }, 401)
      if (route.events?.length) {
        const event = request.headers.get('x-github-event') ?? request.headers.get('x-event-type') ?? ''
        if (event && !route.events.includes(event)) return json({ skipped: true, event })
      }
      let payload: unknown
      try {
        payload = JSON.parse(body)
      } catch {
        payload = body
      }
      const prompt = formatPrompt(route.prompt, payload)
      if (route.deliverOnly && route.deliver) {
        const target = parseDeliveryTarget(route.deliver)
        const r = await deliver(target, prompt)
        return json({ delivered: r.success, error: r.error }, r.success ? 200 : 502)
      }
      const source: SessionSource = { platform: instanceId, chatId: route.path }
      const reply = await dispatchInbound({ source, text: prompt })
      if (route.deliver) {
        const target = parseDeliveryTarget(route.deliver)
        if (reply) await deliver(target, reply)
      }
      return json({ ok: true, reply: reply.slice(0, 500) })
    }
  }
  return json({ error: 'not found' }, 404)
}
