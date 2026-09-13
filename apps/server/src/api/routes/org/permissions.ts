/** Permission rules API — CRUD for CC-parity rules across layers, backed by
 *  the ~/.lucky/permissions.json store (NOT config.json). Sync store singleton,
 *  so reads are in-memory; writes go through atomic writePermissions(). */

import { Hono } from 'hono';
import { z } from 'zod';
import { loadPermissions, writePermissions, matchPermissionPattern } from '@/utils/permissions/index.js';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';
import { dispatch, EVENTS } from '@/services/bootstrap/events.js';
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

/** Structural shape of the dsh permission-presets registry (ambient cordis
 *  typing lives in the dsh plugin, not this compilation). */
interface PresetRegistry {
  defaultPreset: string;
  names: string[];
  resolve(id: string): { name?: string; description?: string; sandbox: string; approval: string };
  /** The client-option builder dsh's own UI renders (label = configured name,
   *  falling back to the table key). */
  optionOf(id: string): { value: string; name: string; description?: string };
}

async function presetRegistry(): Promise<PresetRegistry | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = await getDshContext();
    return (ctx as { permissionPresets?: PresetRegistry }).permissionPresets ?? null;
  } catch {
    return null;
  }
}

/** Structural shape of the dsh settings service (typed via the dsh-settings
 *  ambient declarations; the runtime call goes through the same ctx cast). */
type SettingsNs = import('@deepseek-ai/dsh-settings').SettingsNamespace;
interface DshSettings {
  mutate(
    ns: SettingsNs,
    ops: Array<{ op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }>
  ): Promise<void>;
}

/** The permission namespace dsh-permission-presets registers. */
const PRESET_NS = 'permission' as SettingsNs;

/** One-shot: relay dsh permission-namespace settings commits onto the lucky
 *  bus, so a preset flip from ANY writer (this route or the dsh composer's
 *  /permissions — same host process) reaches the open panel by subscription
 *  instead of it polling. Attached on the first successful dsh read; retried
 *  on later reads while the host is still booting. */
let modeWatchAttached = false;
async function attachModeWatch(): Promise<void> {
  if (modeWatchAttached || !isDshHostReady()) return;
  modeWatchAttached = true;
  try {
    const ctx = await getDshContext();
    ctx.on('settings/updated', (ns: unknown) => {
      if (ns !== PRESET_NS) return;
      dispatch(EVENTS.PERMISSION_MODE_CHANGED);
    });
  } catch (e: any) {
    modeWatchAttached = false;
    log.debug({ err: e?.message }, 'permission mode watch not attached yet');
  }
}

/** One advertised dsh preset, projected through the registry's own option and
 *  spec builders. Exported — the console's permission panel reads this shape. */
export interface DshPresetSpec {
  id: string;
  name?: string;
  description?: string;
  sandbox: string;
  approval: string;
}

/** The live mode snapshot: the dsh default preset id plus the advertised
 *  preset table (whatever the deployed dsh registry carries — never a
 *  lucky-side copy of the ids). Options pass through the registry's own
 *  client-option builder so labels follow dsh verbatim. */
export interface PermissionModeState {
  dshAvailable: boolean;
  preset: string | null;
  presets: DshPresetSpec[];
}

async function modeSnapshot(): Promise<PermissionModeState> {
  void attachModeWatch();
  const pp = await presetRegistry();
  if (!pp) return { dshAvailable: false, preset: null, presets: [] };
  const presets = pp.names.map((id): DshPresetSpec => {
    try {
      const opt = pp.optionOf(id);
      const spec = pp.resolve(id);
      return {
        id,
        name: opt.name,
        description: opt.description,
        sandbox: spec.sandbox,
        approval: spec.approval,
      };
    } catch {
      return { id, name: undefined, description: undefined, sandbox: '', approval: '' };
    }
  });
  return { dshAvailable: true, preset: pp.defaultPreset, presets };
}

// GET /api/v1/permissions/mode — the dsh permission state: the default preset
// id plus the advertised preset table.
app.get('/mode', async (c) => c.json(await modeSnapshot()));

const PresetBody = z.object({
  /** A dsh-advertised preset id (checked against the live registry below —
   *  the same choices dsh's own settings schema offers); null/absent removes
   *  the user override so the composition default applies again. Affects new
   *  sessions only — live sessions keep their pinned preset. */
  preset: z.string().min(1).max(64).nullable().optional(),
});

// PUT /api/v1/permissions/mode — write dsh settings permission.defaultPreset
// (the same seam the dsh web client's /permission writes). Path mutation, not
// a merge patch: the unset op is the only way back to the dsh default, which
// lives in the composition base below the user layer.
app.put('/mode', async (c) => {
  const parsed = PresetBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400);
  if (!isDshHostReady()) return c.json({ error: 'dsh host not ready' }, 503);
  const preset = parsed.data.preset;
  if (preset) {
    const pp = await presetRegistry();
    // 'custom' is dsh's derived not-a-preset state — never a switch target.
    if (!pp || !pp.names.includes(preset)) {
      return c.json({ error: `unknown preset "${preset}"`, choices: pp?.names ?? [] }, 400);
    }
  }
  try {
    const ctx = await getDshContext();
    const settings = (ctx as { settings?: DshSettings }).settings;
    if (!settings) return c.json({ error: 'settings service unavailable' }, 503);
    const ops = preset
      ? [{ op: 'set' as const, path: ['defaultPreset'], value: preset }]
      : [{ op: 'unset' as const, path: ['defaultPreset'] }];
    await settings.mutate(PRESET_NS, ops);
    log.info({ preset: preset ?? null }, 'Permission preset set');
    dispatch(EVENTS.PERMISSION_MODE_CHANGED);
    return c.json(await modeSnapshot());
  } catch (e: any) {
    log.error({ err: e?.message }, 'Failed to set permission preset');
    return c.json({ error: 'failed to set preset', message: e?.message }, 500);
  }
});

// POST /api/v1/permissions/match — test a tool call against current rules
const MatchSchema = z.object({
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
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
