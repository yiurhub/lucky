/** Permission rules API — CRUD for CC-parity rules across layers, backed by
 *  the ~/.lucky/permissions.json store (NOT config.json). Sync store singleton,
 *  so reads are in-memory; writes go through atomic writePermissions(). */

import { Hono } from 'hono';
import { z } from 'zod';
import { loadPermissions, writePermissions, matchPermissionPattern } from '@/utils/permissions/index.js';
import { getModeSnapshot, setMode } from '@/agents/core/mode-store.js';
import logger from '@/utils/logger.js';

const log = logger('permissions-route');

const app = new Hono();

const AddRuleSchema = z.object({
  toolName: z.string().min(1).max(200),
  ruleContent: z.string().max(500).optional(),
  behavior: z.enum(['allow', 'deny', 'ask']),
  layer: z.enum(['session', 'project', 'local', 'user', 'policy']).default('local'),
  /** Optional: index in the layer's array to insert at (default: append) */
  index: z.number().int().optional(),
});

const DeleteRuleSchema = z.object({
  layer: z.enum(['session', 'project', 'local', 'user', 'policy']),
  toolName: z.string().min(1).max(200),
  ruleContent: z.string().max(500).optional(),
  behavior: z.enum(['allow', 'deny', 'ask']),
});

// GET /api/v1/permissions — list all rules by layer
app.get('/', (c) => {
  const perm = loadPermissions();
  return c.json({
    session: perm.session,
    project: perm.project,
    local: perm.local,
    user: perm.user,
    policy: perm.policy,
  });
});

// POST /api/v1/permissions — add a rule to a layer
app.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = AddRuleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  }

  const { toolName, ruleContent, behavior, layer, index } = parsed.data;
  const newRule = { toolName, ...(ruleContent ? { ruleContent } : {}), behavior, createdAt: Date.now() };

  const next = { ...loadPermissions() };
  const rules = (next[layer] = [...next[layer]]);
  if (typeof index === 'number' && index >= 0 && index <= rules.length) {
    rules.splice(index, 0, newRule);
  } else {
    rules.push(newRule);
  }

  try {
    writePermissions(next);
    log.info({ toolName, ruleContent, behavior, layer }, 'Permission rule added');
    return c.json({ ok: true, rule: newRule, layer, count: rules.length }, 201);
  } catch (e: any) {
    log.error({ err: e?.message }, 'Failed to save permission rule');
    return c.json({ error: 'failed to save', message: e?.message }, 500);
  }
});

// DELETE /api/v1/permissions — remove a rule from a layer by
// (toolName, ruleContent, behavior) match. Index-based removal drifted
// after every add/remove and could delete the wrong rule; value-based
// match is stable across list mutations.
app.delete('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = DeleteRuleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  }

  const { layer, toolName, ruleContent, behavior } = parsed.data;
  const next = { ...loadPermissions() };
  const rules = next[layer];
  const i = rules.findIndex(
    (r) => r.toolName === toolName && (r.ruleContent ?? '') === (ruleContent ?? '') && r.behavior === behavior
  );
  if (i < 0) {
    return c.json({ error: 'rule not found', layer, toolName, ruleContent, count: rules.length }, 404);
  }
  const removed = rules[i];
  next[layer] = rules.filter((_, j) => j !== i);

  try {
    writePermissions(next);
    log.info({ toolName: removed.toolName, layer }, 'Permission rule deleted');
    return c.json({ ok: true, removed, layer, count: next[layer].length });
  } catch (e: any) {
    log.error({ err: e?.message }, 'Failed to delete permission rule');
    return c.json({ error: 'failed to save', message: e?.message }, 500);
  }
});

const ModeBody = z.object({ mode: z.enum(['default', 'plan', 'accept-edits', 'bypass-permissions']) });

// GET /api/v1/permissions/mode — the live permission mode (CC parity).
app.get('/mode', (c) => c.json({ mode: getModeSnapshot() }));

// PUT /api/v1/permissions/mode — flip the mode. bypass-permissions skips every
// approval gate (CC's --dangerously-skip-permissions); the graph reads the mode
// per turn, so the flip takes effect on the next callModel.
app.put('/mode', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ModeBody.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  setMode(parsed.data.mode);
  log.info({ mode: parsed.data.mode }, 'Permission mode set');
  return c.json({ ok: true, mode: parsed.data.mode });
});

// POST /api/v1/permissions/match — test a tool call against current rules
const MatchSchema = z.object({
  toolName: z.string(),
  args: z.record(z.unknown()).optional(),
});

app.post('/match', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = MatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  }
  const { toolName, args = {} } = parsed.data;
  const m = matchPermissionPattern(toolName, args);
  return c.json(
    m
      ? { match: true, layer: m.layer, behavior: m.behavior, toolName: m.toolName, ruleContent: m.ruleContent }
      : { match: false }
  );
});

export default app;
