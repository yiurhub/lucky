/**
 * Read + targeted-write of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no full-file HTTP write
 * path. Cache key off config.json mtime so editor saves are visible within
 * one poll instead of waiting for the next manual restart.
 */
import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import { loadConfig, writeConfig, reloadConfig, getLuckyDir, getDefaultCwd } from '@/config/index.js';
import { resolveSessionCwd } from '@/services/session/config.js';
import { cachedJsonString } from '@/services/bootstrap/cache.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');

app.get('/export', async (c) => {
  const body = await cachedJsonString('config:export', [CONFIG_FILE], async () => loadConfig());
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const DefaultCwd = z.object({ cwd: z.string() });

/** Returns `{cwd}` — the default working directory in absolute form, empty
 *  when unset. Only consulted when a session is created, so running
 *  conversations keep their own directory. */
app.get('/cwd', async (c) => {
  const body = await cachedJsonString('config:cwd', [CONFIG_FILE], async () => ({ cwd: getDefaultCwd() ?? '' }));
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

/** Body: `{cwd}` — empty string clears the setting (the process-cwd default).
 *  A path that is not an existing directory is refused here rather than
 *  quietly ignored at session creation. */
app.put('/cwd', async (c) => {
  const parsed = DefaultCwd.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const input = parsed.data.cwd.trim();
  const resolved = input ? await resolveSessionCwd(input) : '';
  if (resolved === undefined) return c.json({ error: `not a directory: ${input}` }, 400);
  const cfg = loadConfig();
  writeConfig({ ...cfg, defaults: { ...cfg.defaults, cwd: resolved } });
  reloadConfig();
  return c.json({ ok: true, cwd: resolved });
});

export default app;
