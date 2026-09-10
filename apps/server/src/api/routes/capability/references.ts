/** Reference-completion proxies — thin GET faces over the in-process dsh
 *  ctx feeding the live2d input trigger ('@' file/session, '/' commands).
 *  Candidates pass through verbatim (session candidates carry their canonical
 *  mention). Read-only: a proxy never creates the active session's agent —
 *  no live agent means an empty list, so a completion keystroke can't spin
 *  up a session. Mounted at /api/v1. */

import { Hono } from 'hono';
import { SessionId } from '@deepseek-ai/dsh-session';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';
import { getActiveSessionId } from '@/services/session/index.js';
import logger from '@/utils/logger.js';

const log = logger('references-route');

const app = new Hono();

/** Structural shapes of the dsh services (ambient cordis typing lives in the
 *  dsh packages, not this compilation — same cast discipline as org/permissions). */
interface DshAgent {
  agents?: { get(id: unknown): { agent: unknown } | undefined };
  fileReferences?: { list(agent: unknown, query: string, signal: AbortSignal): Promise<unknown[]> };
  sessionReferenceResolver?: {
    remoteExportCandidates(agent: unknown, query: string, signal: AbortSignal): Promise<unknown[]>;
  };
  commands?: { list(agent: unknown): readonly unknown[] };
}

/** The live agent for the active session, or null. */
async function activeAgent(): Promise<{ ctx: DshAgent; agent: unknown } | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = (await getDshContext()) as unknown as DshAgent;
    const sid = getActiveSessionId();
    if (!sid) return null;
    const agent = ctx.agents?.get(SessionId(sid))?.agent ?? null;
    return agent ? { ctx, agent } : null;
  } catch (e: unknown) {
    log.warn({ err: (e as Error)?.message }, 'reference proxy: dsh ctx unavailable');
    return null;
  }
}

// GET /api/v1/file-references?query= — workspace file/dir candidates for '@'.
app.get('/file-references', async (c) => {
  const hit = await activeAgent();
  if (!hit?.ctx.fileReferences) return c.json([]);
  try {
    return c.json(await hit.ctx.fileReferences.list(hit.agent, c.req.query('query') ?? '', c.req.raw.signal));
  } catch (e: unknown) {
    if ((e as Error)?.name !== 'AbortError') log.warn({ err: (e as Error)?.message }, 'file-references failed');
    return c.json([]);
  }
});

// GET /api/v1/session-references?query= — mention-carrying session candidates.
app.get('/session-references', async (c) => {
  const hit = await activeAgent();
  if (!hit?.ctx.sessionReferenceResolver) return c.json([]);
  try {
    return c.json(
      await hit.ctx.sessionReferenceResolver.remoteExportCandidates(
        hit.agent,
        c.req.query('query') ?? '',
        c.req.raw.signal
      )
    );
  } catch (e: unknown) {
    if ((e as Error)?.name !== 'AbortError') log.warn({ err: (e as Error)?.message }, 'session-references failed');
    return c.json([]);
  }
});

// GET /api/v1/commands — advertised slash commands (name + description).
app.get('/commands', async (c) => {
  const hit = await activeAgent();
  if (!hit?.ctx.commands) return c.json([]);
  try {
    return c.json(hit.ctx.commands.list(hit.agent));
  } catch (e: unknown) {
    log.warn({ err: (e as Error)?.message }, 'commands list failed');
    return c.json([]);
  }
});

export default app;
