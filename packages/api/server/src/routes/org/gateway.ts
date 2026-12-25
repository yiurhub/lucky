/** Gateway HTTP routes — the external inbound protocols only: the generic
 *  webhook router and the Feishu callback. The console's JSON endpoints live
 *  on the provider RPC surface; these stay HTTP because platforms and Feishu
 *  call them directly. The gateway engine is published by the @lucky/dsh-gateway
 *  plugin as the `gateway` ctx service, reachable after the dsh host booted. */

import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { AgentGatewayService } from '@lucky/agent-contract'
import { sendJson, sendWebResponse, toWebRequest, type HttpContext, type HttpRoute } from '@lucky/api-server/http.js'

/** Resolve the gateway service, or null when the host isn't up. */
async function gatewayService(): Promise<AgentGatewayService | null> {
  if (!isAgentRuntimeReady()) return null
  try {
    const ctx = await getAgentContext()
    const svc = ctx.get('gateway') as AgentGatewayService | undefined
    return svc ?? null
  } catch {
    return null
  }
}

/** Generic configured webhook routes — delegated to the plugin's webhook
 *  router (HMAC validation + prompt template live in the engine). Routes from
 *  every enabled webhook instance are merged; each keeps its own instance. */
async function handleWebhook(ctx: HttpContext): Promise<void> {
  const svc = await gatewayService()
  if (!svc) {
    sendJson(ctx.res, 503, { error: 'gateway unavailable' })
    return
  }
  await sendWebResponse(ctx.res, await svc.handleWebhook(await toWebRequest(ctx)))
}

/** Feishu callback (Hermes feishu webhook parity). The handler verifies the
 *  callback before answering anything — including the URL-verification
 *  challenge, which is not echoed back to an unauthenticated caller. A setup
 *  with one feishu instance needs no id in the URL. */
async function handleFeishu(ctx: HttpContext, instanceId?: string): Promise<void> {
  const svc = await gatewayService()
  if (!svc) {
    sendJson(ctx.res, 503, { error: 'gateway unavailable' })
    return
  }
  await sendWebResponse(ctx.res, await svc.handleFeishu(await toWebRequest(ctx), instanceId))
}

export const gatewayRoutes: HttpRoute[] = [
  { method: 'ALL', path: '/hooks/webhook/*', handler: handleWebhook },
  { method: 'POST', path: '/hooks/feishu/webhook', handler: ctx => handleFeishu(ctx) },
  { method: 'POST', path: '/hooks/feishu/:instance/webhook', handler: ctx => handleFeishu(ctx, ctx.params.instance) },
]
