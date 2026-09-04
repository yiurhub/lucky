/**
 * Lucky-tools plugin — compat aggregate over the per-tool plugins
 * (`plugins/lucky-tool-*`, packages `@lucky/dsh-tool-*`). Each lucky tool is
 * already an independent dsh-shaped plugin that registers itself into
 * `ctx.tools`; while the bundle patch keeps this single row, `apply()` mounts
 * them all as child fibers on its own context. Once per-tool rows move into
 * the patch layer (or a profile bundle list), this package shrinks to
 * nothing — the children do not depend on it.
 *
 * Names already registered by a dsh-shipped tool (read/write/edit from
 * tool-fs, bash from tool-bash, …) are left alone by the children —
 * `ctx.tools.register` throws on duplicates within one layer, and the
 * dsh-native definition keeps the slot.
 */
import type { Context, Plugin } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import * as toolAgent from '../../lucky-tool-agent/src/index.js';
import * as toolAsk from '../../lucky-tool-ask/src/index.js';
import * as toolBash from '../../lucky-tool-bash/src/index.js';
import * as toolEdit from '../../lucky-tool-edit/src/index.js';
import * as toolMcp from '../../lucky-tool-mcp/src/index.js';
import * as toolMemory from '../../lucky-tool-memory/src/index.js';
import * as toolPersona from '../../lucky-tool-persona/src/index.js';
import * as toolPlan from '../../lucky-tool-plan/src/index.js';
import * as toolRead from '../../lucky-tool-read/src/index.js';
import * as toolScheduler from '../../lucky-tool-scheduler/src/index.js';
import * as toolSearch from '../../lucky-tool-search/src/index.js';
import * as toolSkill from '../../lucky-tool-skill/src/index.js';
import * as toolWrite from '../../lucky-tool-write/src/index.js';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — the children carry the rows). */
export const Config = z.object({});

/** Every per-tool plugin this aggregate mounts (mount = register order). */
const TOOL_PLUGINS: Plugin[] = [
  toolAgent,
  toolAsk,
  toolBash,
  toolEdit,
  toolMcp,
  toolMemory,
  toolPersona,
  toolPlan,
  toolRead,
  toolScheduler,
  toolSearch,
  toolSkill,
  toolWrite,
];

/** Mount one child plugin; a failure is contained and logged, never fatal. */
function mount(ctx: Context, plugin: Plugin): void {
  Promise.resolve(ctx.plugin(plugin, {})).catch((error: unknown) => {
    ctx.logger.warn(`tool plugin mount failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Mounts every
 * per-tool plugin as a child fiber; each child's disposal (this fiber's
 * disposal) unregisters its tools.
 */
export function apply(ctx: Context): void {
  for (const plugin of TOOL_PLUGINS) mount(ctx, plugin);
}
