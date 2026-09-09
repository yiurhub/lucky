/** Gateway API — visualization + management data for the console page, and
 *  the webhook / feishu inbound endpoints. The gateway engine (adapters,
 *  dispatch, delivery, logs) lives in the @lucky/dsh-gateway plugin; every
 *  handler here delegates through the `luckyGateway` ctx service, which is
 *  only reachable after the dsh host booted. The feishu URL-verification
 *  challenge answers host-independent (platform handshake must never 503). */

import { Hono } from 'hono';
import type { Context as HonoContext } from 'hono';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';

/** Structural shape of the @lucky/dsh-gateway ctx service (kept local so the
 *  route layer has no package edge into the plugin). */
interface GatewaySvc {
  status(): unknown;
  logs(): unknown;
  config(): Promise<unknown>;
  updateConfig(cfg: unknown): Promise<void>;
  reconnect(name: string): Promise<{ ok: boolean; error?: string }>;
  resetSession(platform: string, chatId?: string): Promise<{ ok: boolean; error?: string }>;
  handleWebhook(c: HonoContext): Promise<Response>;
  handleFeishu(c: HonoContext): Promise<Response>;
}

const app = new Hono();

/** Resolve the gateway plugin service, or null when the host isn't up. */
async function gatewayService(): Promise<GatewaySvc | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = await getDshContext();
    const svc = ctx.get('luckyGateway') as GatewaySvc | undefined;
    return svc ?? null;
  } catch {
    return null;
  }
}

// ── Visualization + management endpoints (mounted at /api/v1/gateway/*;
//    the /gateway segment lives on the routes — the sub-app is mounted at
//    /api/v1 so webhook paths below stay unprefixed) ──
app.get('/gateway/status', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false, platforms: [], connected: [], metrics: {}, logs: [] }, 503);
  return c.json(svc.status());
});

app.get('/gateway/logs', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false, logs: [] }, 503);
  return c.json({ logs: svc.logs() });
});

app.get('/gateway/config', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false }, 503);
  return c.json(await svc.config());
});

app.put('/gateway/config', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false }, 503);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'invalid body' }, 400);
  await svc.updateConfig(body);
  return c.json({ ok: true, status: svc.status() });
});

app.post('/gateway/platforms/:name/reconnect', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false }, 503);
  const result = await svc.reconnect(c.req.param('name'));
  return result.ok ? c.json({ ok: true }) : c.json({ error: result.error ?? 'reconnect failed' }, 502);
});

// Body: { platform, chatId? } — chatId falls back to the platform's home
// channel. Disposes the session's live twin; the next inbound message
// rebuilds it (see the plugin's resetSession for the seam scope).
app.post('/gateway/sessions/reset', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ available: false }, 503);
  const body = (await c.req.json().catch(() => ({}))) as { platform?: string; chatId?: string };
  if (!body.platform) return c.json({ error: 'platform required' }, 400);
  const result = await svc.resetSession(body.platform, body.chatId);
  return result.ok ? c.json({ ok: true }) : c.json({ error: result.error ?? 'reset failed' }, 502);
});

// ── Inbound endpoints (mounted at /api/v1/webhook/* + /api/v1/feishu/webhook) ──
/** Generic configured webhook routes — delegated to the plugin's webhook
 *  router (HMAC validation + prompt template live in the engine). */
app.all('/webhook/*', async (c) => {
  const svc = await gatewayService();
  if (!svc) return c.json({ error: 'gateway unavailable' }, 503);
  return svc.handleWebhook(c as HonoContext);
});

/** Feishu callback (Hermes feishu webhook parity): the URL-verification
 *  challenge always answers so the platform handshake works even before the
 *  host is ready; text messages dispatch to the agent fire-and-forget. */
app.post('/feishu/webhook', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { type?: string; challenge?: string };
  if (body.type === 'url_verification' && body.challenge) return c.json({ challenge: body.challenge });
  const svc = await gatewayService();
  if (!svc) return c.json({ ok: true });
  return svc.handleFeishu(c as HonoContext);
});

export default app;
