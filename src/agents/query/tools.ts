/** Tool binding — resolve the bound StructuredTool[] for a turn:
 *  lucky's pool (builtins + synced MCP) unioned with the dsh host's ctx.tools
 *  registry (builtins win on collision — syncDshTools), minus user-disabled
 *  names (`tools.json`), plus per-call passthrough tools, filtered to
 *  read-only in plan mode — except `write`/`edit`, which stay available so
 *  the model can author the plan file (the path is gated to the plan dir
 *  inside each tool body; CC `isPlanMode` parity). Re-read each turn so a
 *  settings toggle takes effect next turn. */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { StructuredTool } from '@langchain/core/tools';
import { tools, toolMeta, syncDshTools } from '../core/tool-registry.js';
import type { TurnOptions } from './types.js';
import { getLuckyDir } from '@/config/index.js';

export async function buildToolSet(opts: TurnOptions): Promise<StructuredTool[]> {
  await syncDshTools();
  let disabled = new Set<string>();
  try {
    const f = join(getLuckyDir(), 'tools.json');
    if (existsSync(f)) {
      const parsed = JSON.parse(readFileSync(f, 'utf-8')) as { enabled?: Record<string, boolean> };
      disabled = new Set(
        Object.entries(parsed.enabled ?? {})
          .filter(([, on]) => on === false)
          .map(([n]) => n)
      );
    }
  } catch {
    /* no opt-outs */
  }
  const filtered = tools.filter((t) => !disabled.has(t.name));
  const visible = opts.extraTools?.length ? [...filtered, ...opts.extraTools] : filtered;
  // Plan mode: read-only tools + write/edit (plan-file only, gated in-tool).
  return opts.mode === 'plan'
    ? visible.filter((t) => toolMeta[t.name]?.readOnly === true || t.name === 'write' || t.name === 'edit')
    : visible;
}
