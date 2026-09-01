/**
 * Read + targeted-write of ~/.lucky/config.json for the settings UI; the
 * file's mtime watcher picks up edits directly — no full-file HTTP write
 * path. Cache key off config.json mtime so editor saves are visible within
 * one poll instead of waiting for the next manual restart.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { join } from 'path';
import { loadConfig, writeConfig, reloadConfig, getLuckyDir } from '@/config/index.js';
import { cachedJsonString } from '@/services/bootstrap/cache.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');

app.get('/export', async (c) => {
  const body = await cachedJsonString('config:export', [CONFIG_FILE], async () => loadConfig());
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

/** Patch the interaction surface ("window" = OS popup, "inline" = dsh web
 *  card). Targeted sub-key write following the provider/tts routes'
 *  load→mutate→writeConfig→reloadConfig pattern; hot reload applies it to
 *  the next park without restart. */
const SurfacePatchSchema = z.object({
  approval: z.enum(['window', 'inline']).optional(),
  ask: z.enum(['window', 'inline']).optional(),
});

app.put('/interaction-surface', async (c) => {
  const parsed = SurfacePatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const cfg = loadConfig();
  if (parsed.data.approval) cfg.interaction.approval.surface = parsed.data.approval;
  if (parsed.data.ask) cfg.interaction.ask.surface = parsed.data.ask;
  writeConfig(cfg);
  reloadConfig();
  return c.json({ ok: true, surface: loadConfig().interaction });
});

/** Patch the runtime loop owner (`dsh.loopDefault`: "lucky" = QueryEngine,
 *  "dsh" = upstream AgentLoop). The lucky-loop plugin watches config flips
 *  and swaps the exclusive AgentFactory slot live — the next session
 *  create/resume runs on the new engine, no restart. */
const LoopPatchSchema = z.object({ loopDefault: z.enum(['lucky', 'dsh']) });

app.put('/loop-default', async (c) => {
  const parsed = LoopPatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const cfg = loadConfig();
  cfg.dsh = { ...cfg.dsh, loopDefault: parsed.data.loopDefault };
  writeConfig(cfg);
  reloadConfig();
  return c.json({ ok: true, dsh: loadConfig().dsh });
});

export default app;
