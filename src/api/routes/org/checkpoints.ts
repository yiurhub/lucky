// Checkpoints — whole-worktree snapshot list / restore / diff.
// Backed by `@/services/checkpoints/checkpoint-manager.ts` (Hermes
// checkpoint_manager port). The rollback safety net behind the agent's
// destructive file ops; exposes the same surface the frontend needs for
// /rollback. Workdir defaults to the server process cwd.

import { Hono } from 'hono';
import { z } from 'zod';
import { getCheckpointManager } from '@/services/checkpoints/checkpoint-manager.js';

const app = new Hono();

/** List checkpoints for a working directory (`?workdir=`, default server cwd). */
app.get('/', async (c) => {
  const workDir = c.req.query('workdir') || process.cwd();
  const entries = await getCheckpointManager().list(workDir);
  return c.json({ workdir: workDir, checkpoints: entries });
});

const RestoreSchema = z.object({
  workdir: z.string().min(1).optional(),
  /** Commit hash or 1-based checkpoint number (newest = 1). */
  ref: z.union([z.string(), z.number()]),
  filePath: z.string().optional(),
});

app.post('/restore', async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = RestoreSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const mgr = getCheckpointManager();
  const workDir = parsed.data.workdir ?? process.cwd();
  const hash = await mgr.resolveSnapshot(workDir, parsed.data.ref);
  if (!hash) return c.json({ error: `Checkpoint '${parsed.data.ref}' not found` }, 404);
  const res = await mgr.restore(hash, workDir, parsed.data.filePath);
  return c.json(res, res.success ? 200 : 400);
});

/** Preview the diff between a checkpoint (`?ref=`) and the current tree. */
app.get('/diff', async (c) => {
  const workDir = c.req.query('workdir') || process.cwd();
  const ref = c.req.query('ref') ?? '';
  const mgr = getCheckpointManager();
  const hash = await mgr.resolveSnapshot(workDir, ref);
  if (!hash) return c.json({ error: `Checkpoint '${ref}' not found` }, 404);
  const res = await mgr.diff(hash, workDir);
  return c.json(res, res.success ? 200 : 400);
});

export default app;
