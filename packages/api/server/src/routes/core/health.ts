import { Hono } from 'hono';
import { agentReady, isAgentInitialized } from '@lucky/agents-core/index.js';
import { listSessions } from '@lucky/services-session/sessions.js';

const app = new Hono();

app.get('/', async (c) => {
  // Warm the agent on first probe (single-flight — free after the first call)
  // so /health reaches `ready` shortly after `serve` binds, instead of sitting
  // at `not_initialized` until the first chat. Fire-and-forget: this request
  // reports the current state; the next poll sees `ready`.
  void agentReady();
  return c.json({
    status: 'ok',
    agent: isAgentInitialized() ? 'ready' : 'not_initialized',
    sessions: (await listSessions()).length,
  });
});

export default app;
