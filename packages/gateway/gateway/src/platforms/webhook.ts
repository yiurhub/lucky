/** Generic webhook platform — Hermes `gateway/platforms/webhook.py` core-behavior
 *  port. lucky already runs a Hono server, so the webhook mounts its routes on
 *  it (Hermes spins up a separate aiohttp server — the adaptation is the route
 *  host, the behavior is identical: receive POST → HMAC-validate → format prompt
 *  → dispatch to agent or deliver-only).
 *
 *  Route config lives in gateway.json on a webhook instance: each instance's
 *  `extra.routes` holds {path, secret, prompt, events?, deliver?, deliverOnly?}.
 *  `secret` is HMAC-required (set "INSECURE_NO_AUTH" to skip). `prompt` is a
 *  `{json}` / `{field}` template formatted with the POST body.
 *  `deliverOnly=true` skips the agent — the rendered prompt is the delivered
 *  message (push notifications / alerts). */
import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { secretEquals } from '../crypto.js'
import { loadGatewayConfig } from '../config.js'
import { dispatchInbound, deliver } from '../index.js'
import { parseDeliveryTarget, type SessionSource } from '../types.js'
import logger from '../logger.js'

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
  // {field.subfield} → dot-path into the JSON object.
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

/** Build the webhook Hono router from every enabled webhook instance's routes.
 *  Each route's inbound messages carry that instance's id, so two webhook
 *  instances drive two conversations. */
export async function buildWebhookRouter(): Promise<Hono> {
  const app = new Hono()
  const cfg = await loadGatewayConfig()
  for (const [instanceId, pcfg] of Object.entries(cfg.platforms)) {
    if (pcfg?.platform !== 'webhook' || !pcfg.enabled) continue
    const routes = Array.isArray(pcfg.extra.routes) ? (pcfg.extra.routes as WebhookRoute[]) : []
    for (const route of routes) {
      if (!route.path || !route.secret || !route.prompt) {
        log.warn({ route: route.path }, 'webhook route missing path/secret/prompt — skipped')
        continue
      }
      const fullPath = `/api/v1/webhook/${route.path.replace(/^\//, '')}`
      app.post(fullPath, async (c) => {
        const body = await c.req.text()
        // HMAC validation (X-Webhook-Signature / X-Hub-Signature-256).
        const sig =
          c.req.header('x-webhook-signature') ??
          c.req.header('x-hub-signature-256') ??
          c.req.header('x-webhook-signature-v2')
        if (!verifyHmac(route.secret, body, sig ?? undefined)) {
          return c.json({ error: 'invalid signature' }, 401)
        }
        // Event filter (optional header-based).
        if (route.events?.length) {
          const event = c.req.header('x-github-event') ?? c.req.header('x-event-type') ?? ''
          if (event && !route.events.includes(event)) return c.json({ skipped: true, event }, 200)
        }
        let payload: unknown
        try {
          payload = JSON.parse(body)
        } catch {
          payload = body
        }
        const prompt = formatPrompt(route.prompt, payload)
        // deliverOnly: skip the agent — the rendered prompt IS the message.
        if (route.deliverOnly && route.deliver) {
          const target = parseDeliveryTarget(route.deliver)
          const r = await deliver(target, prompt)
          return c.json({ delivered: r.success, error: r.error }, r.success ? 200 : 502)
        }
        // Full agent dispatch.
        const source: SessionSource = { platform: instanceId, chatId: route.path }
        const reply = await dispatchInbound({ source, text: prompt })
        if (route.deliver) {
          const target = parseDeliveryTarget(route.deliver)
          if (reply) await deliver(target, reply)
        }
        return c.json({ ok: true, reply: reply.slice(0, 500) })
      })
      log.info({ path: fullPath, instance: instanceId }, 'webhook route mounted')
    }
  }
  return app
}
