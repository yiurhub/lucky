/**
 * Read + targeted-write of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no full-file HTTP write
 * path. Cache key off config.json mtime so editor saves are visible within
 * one poll instead of waiting for the next manual restart.
 */
import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import { getLuckyDir } from '@lucky/home-paths';
import { loadConfig, writeConfig, reloadConfig, getDefaultCwd } from '@lucky/settings/store.js';
import { resolveSessionCwd } from '@lucky/session/config.js';
import { cachedJsonString } from '@lucky/bootstrap/cache.js';
import { getDshContext, isDshHostReady } from '@lucky/dsh-core/host.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');

app.get('/export', async (c) => {
  const body = await cachedJsonString('config:export', [CONFIG_FILE], async () => loadConfig());
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const DefaultCwd = z.object({ cwd: z.string() });

/** dsh's own workspace projection (`ctx.workspaceRegistry.list()`), which is
 *  the same durable registry dsh's sidebar renders — the working-directory
 *  option list is that projection, never a lucky-side directory scan. `null`
 *  while the host is down (or its workspace plugin is not mounted): an
 *  unavailable registry must not read as an empty one. */
async function listWorkspaces(): Promise<{ id: string; path: string; title: string }[] | null> {
  if (!isDshHostReady()) return null;
  try {
    const registry = (await getDshContext()).get('workspaceRegistry');
    return registry?.list().map((w) => ({ id: w.id, path: w.path, title: w.title })) ?? null;
  } catch {
    return null;
  }
}

/** Returns `{cwd, workspaces}` — the default working directory in absolute
 *  form (empty when unset) plus the dsh workspace option list. Only consulted
 *  when a session is created, so running conversations keep their own
 *  directory. Uncached: the workspace half is the live registry, which no
 *  config.json mtime represents. */
app.get('/cwd', async (c) => {
  return c.json({ cwd: getDefaultCwd() ?? '', workspaces: await listWorkspaces() });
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
