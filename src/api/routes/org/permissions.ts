/** Permission rules API — CRUD for CC-parity rules across layers, backed by
 *  the ~/.lucky/permissions.json store (NOT config.json). Sync store singleton,
 *  so reads are in-memory; writes go through atomic writePermissions(). */

import { Hono } from 'hono';
import { z } from 'zod';
import { loadPermissions, writePermissions, matchPermissionPattern } from '@/utils/permissions/index.js';
import { getModeSnapshot, setMode } from '@/agents/core/mode-store.js';
import { loadConfig, writeConfig, reloadConfig } from '@/config/index.js';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';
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

const CC_MODES = ['default', 'plan', 'accept-edits', 'bypass-permissions'] as const;
type CcMode = (typeof CC_MODES)[number];

/** CC mode ↔ lucky preset vocabulary (mirror of @lucky/dsh-permissions). */
const MODE_TO_PRESET: Record<CcMode, string> = {
  default: 'lucky-default',
  plan: 'lucky-plan',
  'accept-edits': 'lucky-accept-edits',
  'bypass-permissions': 'lucky-bypass-permissions',
};
const PRESET_TO_MODE: Record<string, CcMode> = {
  'lucky-default': 'default',
  'lucky-plan': 'plan',
  'lucky-accept-edits': 'accept-edits',
  'lucky-bypass-permissions': 'bypass-permissions',
  'workspace-write': 'default',
  'read-only': 'plan',
  'danger-full-access': 'bypass-permissions',
};

/** Structural shape of the @lucky/dsh-permissions ctx service. */
interface LuckyPermissionsSvc {
  syncNow(): Promise<string | null>;
  snapshot(): {
    loopDefault?: string;
    override?: { source: 'config' | 'legacy-mode' | null; preset?: string };
    defaultPreset: string;
    presets: Array<{ id: string; name?: string; sandbox: string; approval: string }>;
  };
}

async function permissionsSvc(): Promise<LuckyPermissionsSvc | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = await getDshContext();
    return (ctx.get('luckyPermissions') as LuckyPermissionsSvc | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Persist a manual preset override in config.json (`dsh.permissionPreset`;
 *  null clears it and resumes follow-loop). */
function persistOverride(preset: string | null): void {
  const cfg = loadConfig();
  const dsh = cfg.dsh ?? { loopDefault: 'lucky' as const };
  if (preset) dsh.permissionPreset = preset;
  else delete dsh.permissionPreset;
  cfg.dsh = dsh;
  writeConfig(cfg);
  reloadConfig();
}

/** Known preset ids (lucky four + the dsh trio). */
const KNOWN_PRESETS = new Set([
  ...Object.values(MODE_TO_PRESET),
  'workspace-write',
  'read-only',
  'danger-full-access',
  'custom',
]);

const ModeBody = z.object({
  /** CC-parity mode name (legacy vocabulary). */
  mode: z.enum(CC_MODES).optional(),
  /** Preset id from the dsh table; null clears the manual override. */
  preset: z.string().min(1).nullable().optional(),
});

// GET /api/v1/permissions/mode — the live permission model: the legacy CC
// mode (QueryEngine parity) plus the dsh preset default, the preset table,
// the loop owner and the manual override state. Superset response so both
// the legacy console selector and the new preset UI read one endpoint.
app.get('/mode', async (c) => {
  const legacy = { mode: getModeSnapshot() };
  const svc = await permissionsSvc();
  if (!svc) {
    // Host still booting — derive the expected state from config alone.
    const cfg = loadConfig();
    const override = cfg.dsh?.permissionPreset;
    const preset = override ?? (cfg.dsh?.loopDefault === 'dsh' ? 'workspace-write' : 'lucky-default');
    return c.json({ ...legacy, dshAvailable: false, preset, presets: [], loopDefault: cfg.dsh?.loopDefault, override: override ? { source: 'config', preset: override } : { source: null } });
  }
  const snap = svc.snapshot();
  const preset = snap.override?.preset ?? snap.defaultPreset;
  return c.json({
    ...legacy,
    dshAvailable: true,
    preset,
    mode: PRESET_TO_MODE[preset] ?? legacy.mode,
    presets: snap.presets,
    loopDefault: snap.loopDefault,
    override: snap.override,
  });
});

// PUT /api/v1/permissions/mode — set the permission preset. Accepts either
// the legacy CC mode name (mapped to its lucky preset) or a preset id;
// `preset: null` clears the manual override so the default follows the loop
// again. The legacy mode store is kept in sync so the QueryEngine's own
// gate honors the same choice; the dsh default preset updates via the
// plugin (immediately through the service, and on the config watcher).
app.put('/mode', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ModeBody.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  const clear = parsed.data.preset === null;
  const preset = clear
    ? null
    : (parsed.data.preset ?? (parsed.data.mode ? MODE_TO_PRESET[parsed.data.mode] : undefined));
  if (!clear && !preset) return c.json({ error: 'provide mode or preset' }, 400);
  if (!clear && !KNOWN_PRESETS.has(preset!)) return c.json({ error: `unknown preset "${preset}"` }, 400);
  const ccMode = clear ? 'default' : (PRESET_TO_MODE[preset!] ?? (parsed.data.mode ?? 'default'));
  setMode(ccMode); // QueryEngine-interim legacy store (rules + mode file)
  persistOverride(clear ? null : preset!);
  log.info({ mode: ccMode, preset }, 'Permission mode set');
  const svc = await permissionsSvc();
  const applied = svc ? await svc.syncNow() : null;
  return c.json({ ok: true, mode: ccMode, preset: preset ?? undefined, ...(applied ? { applied } : {}) });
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
