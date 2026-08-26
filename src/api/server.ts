import { Hono } from 'hono';
import { Scalar } from '@scalar/hono-api-reference';
import { serve as honoServe } from '@hono/node-server';
import { Server as HttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';
import { getApiPort } from '@/config/index.js';
import { initCoreServices } from '@/services/bootstrap/bootstrap.js';
import { listSessions } from '@/services/session/sessions.js';
import { openapiSpec } from '@/api/openapi.js';
import { corsMiddleware, compressMiddleware, slowLogMiddleware, withSlotMiddleware } from '@/api/middleware/index.js';
import logger from '@/utils/logger.js';

import { coreRouter } from '@/api/routes/core/index.js';
import { chatRouter } from '@/api/routes/chat/index.js';
import { sessionRouter } from '@/api/routes/session/index.js';
import { capabilityRouter } from '@/api/routes/capability/index.js';
import { orgRouter } from '@/api/routes/org/index.js';
import { openaiRouter } from '@/api/routes/openai/index.js';
import { attachEventsWebSocket } from '@/api/ws-events.js';
import { initTTS } from '@/services/tts/tts.js';
import { cleanupMcpClients } from '@/services/mcp/index.js';

export async function serve(): Promise<void> {
  // Single process + Node `worker_threads` for the heavy CPU path
  // (/usage/aggregate). CPU-bound work runs on a Node Worker that gets
  // its OWN stdio (not inherited from us), so its logs cannot leak here.
  // Hermes parity: serve boots silently — no animation, no banner; the only
  // visible surface is the one ready line printed after the socket binds.
  void initCoreServices();
  await initTTS();

  const sessions = await listSessions();

  const port = getApiPort();
  const app = new Hono();

  app.use('*', corsMiddleware);
  app.use('*', compressMiddleware);
  app.use('*', slowLogMiddleware);
  app.use('*', withSlotMiddleware);

  // Brand icon (hermes convention: public/favicon.ico) — read once at boot
  // so favicon requests never touch disk. The same file doubles as the
  // Electron window icon and the console-window icon.
  const iconBuf = await readFile(fileURLToPath(new URL('../../public/favicon.ico', import.meta.url))).catch(() => null);
  if (iconBuf) {
    const iconBytes = new Uint8Array(iconBuf);
    const iconHeaders = { 'Content-Type': 'image/x-icon', 'Cache-Control': 'public, max-age=86400' };
    app.get('/favicon.ico', (c) => c.body(iconBytes, 200, iconHeaders));
  }
  app.get('/openapi.json', (c) => c.json(openapiSpec));
  app.get(
    '/docs',
    Scalar({ spec: { url: '/openapi.json' }, theme: 'purple', pageTitle: 'Lucky API Docs', favicon: '/favicon.ico' })
  );
  app.route('/', coreRouter);
  app.route('/', chatRouter);
  app.route('/', sessionRouter);
  app.route('/', capabilityRouter);
  app.route('/', orgRouter);
  app.route('/', openaiRouter);
  // Hermes gateway webhook parity: mount webhook routes (if configured) so
  // external services can POST → HMAC-validate → agent. Fire-and-forget —
  // webhook routes are additive; the server stays up without them.
  try {
    const { buildWebhookRouter } = await import('@/services/gateway/platforms/webhook.js');
    app.route('/', await buildWebhookRouter());
  } catch {
    /* gateway webhook not configured — skip */
  }

  app.post('/api/v1/feishu/webhook', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as any;
    if (body.type === 'url_verification' && body.challenge) return c.json({ challenge: body.challenge });
    const event = body.event;
    if (event?.message?.message_type === 'text' && event.message.chat_id) {
      let text = '';
      try {
        const content = JSON.parse(event.message.content);
        text = content?.text ?? '';
      } catch {
        text = String(event.message.content ?? '');
      }
      if (text.trim()) {
        const { dispatchInbound, deliver } = await import('@/services/gateway/index.js');
        const { parseDeliveryTarget } = await import('@/services/gateway/types.js');
        void (async () => {
          const reply = await dispatchInbound({
            source: {
              platform: 'feishu',
              chatId: event.message.chat_id,
              userId: event.sender?.sender_id?.open_id,
              threadId: event.message.message_id,
            },
            text,
          });
          if (reply) await deliver(parseDeliveryTarget(`feishu:${event.message.chat_id}`), reply);
        })();
      }
    }
    return c.json({ ok: true });
  });

  const served = (await honoServe({ fetch: app.fetch, port })) as HttpServer | undefined;
  served?.on('error', (e) => {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'EADDRINUSE') {
      console.error(`\n✗ port ${port} already in use.`);
      console.error(`  another lucky serve is running, or a previous`);
      console.error(`  instance didn't release the port. find it with:`);
      console.error(`    netstat -ano | grep :${port}`);
      console.error(`  then: taskkill /F /PID <pid>`);
      process.exit(1);
    }
    throw e;
  });
  if (served instanceof HttpServer) attachEventsWebSocket(served);

  // Hermes parity (web_server.py ready surface): after the socket binds,
  // print one machine-parseable sentinel — for the lucky-live2d desktop
  // spawn to discover the port — plus one human URL line. No boot
  // animation, no "ready in Xs" card, no endpoint panel; background phases
  // (MCP/skills/memory) keep settling after this, exactly like Hermes.
  process.stdout.write(`LUCKY_BACKEND_READY port=${port}\n`);
  process.stdout.write(`  Lucky backend listening on http://localhost:${port}\n`);

  void prewarmHotCaches(sessions.map((s) => s.id));

  await new Promise<void>((resolve) => {
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      // Node registers a default SIGINT/SIGTERM handler that calls
      // process.exit(130). Strip it BEFORE installing ours so the exit
      // code stays 0 (set explicitly below) instead of being raced by
      // Node's internal listener.
      process.removeAllListeners('SIGINT');
      process.removeAllListeners('SIGTERM');
      process.exitCode = 0;
      logger('serve').info({ signal }, 'shutting down');
      const drain = new Promise<void>((r) => setTimeout(r, 500));
      await Promise.race([drain, served?.close?.() ?? drain]);
      await cleanupMcpClients();
      // Stop dsh host and dispose cordis fiber
      try {
        const { stopDshHost } = await import('@/dsh/host.js');
        await stopDshHost();
      } catch (e: any) {
        logger('serve').warn({ err: e?.message }, 'stopDshHost failed');
      }
      resolve();
    };
    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });
  });
  process.exit(0);
}

export {
  createSession,
  getSession,
  listSessions,
  setActiveSession,
  getActiveSession,
} from '@/services/session/sessions.js';

async function prewarmHotCaches(sessionIds: string[]): Promise<void> {
  try {
    const [{ computeSessionStats, loadFullMessages }, { listPersonas }, { list: listSkills }] = await Promise.all([
      import('@/services/session/sessions.js'),
      import('@/services/persona/persona.js'),
      import('@/services/skills/skill.js'),
    ]);
    await Promise.all([Promise.resolve(listPersonas()), listSkills().catch(() => [])]);
    for (const id of sessionIds) {
      await new Promise<void>((r) => setImmediate(r));
      await Promise.all([computeSessionStats(id, false).catch(() => null), loadFullMessages(id).catch(() => [])]);
    }
  } catch (e) {
    logger('serve').warn({ err: (e as Error).message }, 'prewarm failed');
  }
}
