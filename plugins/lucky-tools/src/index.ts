/**
 * Lucky-tools plugin — aggregate over the per-tool plugins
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
 *
 * The Live2D stage tools are registered by this package's own `live2d.ts`
 * child: their bodies run in the pet renderer, so they are projected here
 * (into lucky's module graph) rather than living in a plugin of their own.
 */
import type { Context, Plugin } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import * as toolMcp from '../../lucky-tool-mcp/src/index.js';
import * as toolPersona from '../../lucky-tool-persona/src/index.js';
import * as toolLive2d from './live2d.js';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — the children carry the rows). */
export const Config = z.object({});

/** Every per-tool plugin this aggregate mounts (mount = register order). */
const TOOL_PLUGINS: Plugin[] = [toolMcp, toolPersona, toolLive2d];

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
