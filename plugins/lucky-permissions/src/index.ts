/**
 * Lucky-permissions plugin — provides lucky's CC-parity permission modes as
 * dsh presets and binds the default preset to the loop default.
 *
 * The presets vocabulary itself is injected at composition time (bundle
 * patch restates the `permission` row with four `lucky-*` presets over the
 * dsh trio); this plugin wires the runtime side:
 *
 *  - follow-loop: watches ~/.lucky/config.json (`dsh.loopDefault`). The
 *    effective default preset is the manual override when one is set
 *    (`dsh.permissionPreset` in config, or the legacy ~/.lucky/
 *    permissions.json `mode` ≠ default) and otherwise maps the loop owner —
 *    lucky → `lucky-default`, dsh → `workspace-write`. The result is
 *    applied as the dsh `permission.defaultPreset` settings value, which
 *    `pinInitialPermission` uses for fresh sessions; existing sessions
 *    keep their pinned preset (requirement: switching loop must not touch
 *    live sessions). A user-chosen default that deviates from the two
 *    follow targets is never clobbered.
 *
 *  - `luckyPermissions` ctx service: the /permissions mode API reads the
 *    snapshot and triggers follow-loop syncs through it.
 */

import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import { watchFile, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import type {} from '@deepseek-ai/dsh-permission-presets';
import { settingsNamespace } from '@deepseek-ai/dsh-settings';
import type {} from '@deepseek-ai/dsh-settings';

/** The permission namespace dsh-permission-presets registers. */
const PERMISSION_NS = settingsNamespace('permission');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-permissions';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['permissionPresets', 'settings'] as const;

/** Plugin configuration schema (no options — config.json drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

// ── Lucky preset vocabulary (mirror of the bundle-patch row config) ──
export const LUCKY_PRESETS = {
  'lucky-default': { sandbox: 'workspace-write', approval: 'ask', name: 'Lucky default' },
  'lucky-plan': { sandbox: 'read-only', approval: 'ask', name: 'Lucky plan' },
  'lucky-accept-edits': { sandbox: 'workspace-write', approval: 'ask', name: 'Lucky accept-edits' },
  'lucky-bypass-permissions': { sandbox: 'danger-full-access', approval: 'never', name: 'Lucky bypass-permissions' },
} as const;

/** CC mode → lucky preset (legacy vocabulary). */
export const MODE_TO_PRESET: Record<string, string> = {
  default: 'lucky-default',
  'accept-edits': 'lucky-accept-edits',
  plan: 'lucky-plan',
  'bypass-permissions': 'lucky-bypass-permissions',
};

/** Loop default → follow preset. */
export const LOOP_PRESET: Record<string, string> = { lucky: 'lucky-default', dsh: 'workspace-write' };

/** Defaults the follow-loop may rewrite (a deviation — e.g. a user picking
 *  danger-full-access in the dsh settings — is left alone). */
const OWNED_DEFAULTS = new Set(['lucky-default', 'workspace-write']);

const CONFIG_FILE = join(homedir(), '.lucky', 'config.json');
const LEGACY_MODE_FILE = join(homedir(), '.lucky', 'permissions.json');

interface DshCfg {
  loopDefault?: 'lucky' | 'dsh';
  permissionPreset?: string;
}

function readDshCfg(): DshCfg {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf-8')) as { dsh?: { loopDefault?: unknown; permissionPreset?: unknown } };
    const dsh = raw.dsh ?? {};
    const loopDefault = dsh.loopDefault === 'dsh' || dsh.loopDefault === 'lucky' ? dsh.loopDefault : undefined;
    const permissionPreset = typeof dsh.permissionPreset === 'string' ? dsh.permissionPreset : undefined;
    return { loopDefault, permissionPreset };
  } catch {
    return {};
  }
}

/** Legacy CC mode from ~/.lucky/permissions.json (QueryEngine-era manual
 *  override — still honored until that store is gone). */
function readLegacyMode(): string | undefined {
  try {
    const m = (JSON.parse(readFileSync(LEGACY_MODE_FILE, 'utf-8')) as { mode?: unknown }).mode;
    return typeof m === 'string' ? m : undefined;
  } catch {
    return undefined;
  }
}

/** Manual override preset, when one is set (config wins over legacy mode). */
export function manualOverride(cfg: DshCfg = readDshCfg()): string | undefined {
  if (cfg.permissionPreset) return cfg.permissionPreset;
  const mode = readLegacyMode();
  if (mode && mode !== 'default') return MODE_TO_PRESET[mode] ?? 'lucky-default';
  return undefined;
}

/** The preset the follow-loop wants right now. */
export function followTarget(cfg: DshCfg = readDshCfg()): string {
  const loop = cfg.loopDefault ?? 'lucky';
  return LOOP_PRESET[loop] ?? 'lucky-default';
}

/** Effortless preset resolution: override ?? follow(loop). */
export function effectivePreset(cfg: DshCfg = readDshCfg()): string {
  return manualOverride(cfg) ?? followTarget(cfg);
}

/** Plugin state — the service instance (disposed with the fiber). */
let svc: LuckyPermissionsService | undefined;

/** Lucky-permissions service — API surface for the /permissions mode route. */
export class LuckyPermissionsService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'luckyPermissions');
  }

  /** Recompute the follow target and apply it as the dsh default preset. */
  async syncNow(): Promise<string | null> {
    const ctx = this.ctx;
    try {
      const target = effectivePreset();
      const current: string = ctx.permissionPresets.defaultPreset;
      if (current === target) return target;
      // Never clobber a user-chosen default outside the follow realm.
      if (!OWNED_DEFAULTS.has(current)) return null;
      await ctx.settings.update(PERMISSION_NS, { defaultPreset: target });
      return target;
    } catch (e) {
      this.ctx.logger.warn(`lucky-permissions: follow-loop sync failed: ${String(e)}`);
      return null;
    }
  }

  /** Full snapshot for the API: loop owner, overrides, the resolved dsh
   *  default preset, and the preset table. */
  snapshot(): {
    loopDefault?: 'lucky' | 'dsh';
    override?: { source: 'config' | 'legacy-mode' | null; preset?: string };
    defaultPreset: string;
    presets: Array<{ id: string; name?: string; sandbox: string; approval: string }>;
  } {
    const ctx = this.ctx;
    const cfg = readDshCfg();
    const ov = manualOverride(cfg);
    const presets = ctx.permissionPresets.names.map((id) => {
      try {
        const spec = ctx.permissionPresets.resolve(id);
        return { id, name: spec.name, sandbox: spec.sandbox, approval: spec.approval };
      } catch {
        return { id, sandbox: '', approval: '' };
      }
    });
    return {
      loopDefault: cfg.loopDefault,
      override: ov
        ? { source: cfg.permissionPreset ? 'config' : 'legacy-mode', preset: ov }
        : { source: null },
      defaultPreset: ctx.permissionPresets.defaultPreset,
      presets,
    };
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Publishes
 * the service, aligns the default preset on boot, and watches
 * ~/.lucky/config.json for loop-default / override flips (the config file
 * is the shared surface both sides write atomically).
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    svc = new LuckyPermissionsService(ctx);
    // Boot alignment happens after the permission-presets service pinned
    // existing sessions with its composition default — only future session
    // creation reads the updated settings value.
    void svc.syncNow();
    let watcherStarted = false;
    const startWatcher = (): void => {
      if (watcherStarted) return;
      watcherStarted = true;
      watchFile(CONFIG_FILE, { interval: 2000 }, () => void svc?.syncNow());
    };
    startWatcher();
    return () => {
      watcherStarted = false;
      svc = undefined;
    };
  }, 'lucky-permissions.apply()');
}
