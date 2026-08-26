/**
 * Lucky-tools plugin — projects lucky's builtin tool pool into the dsh
 * `ctx.tools` registry so the dsh ecosystem (other plugins, the web UI tool
 * catalog, Code Mode SDKs) can see and drive lucky's tools.
 *
 * Registration is dsh-side only: lucky's QueryEngine binds its own pool from
 * `src/agents/core/tool-registry.ts` and never reads `ctx.tools`, so a tool
 * is never exposed to the LLM twice. Names already registered globally by a
 * dsh shipped tool (read/write/edit from dsh-tool-fs, bash from
 * dsh-tool-bash, …) are skipped — `ctx.tools.register` throws on duplicate
 * names within one layer, and the dsh-native definition keeps the slot.
 *
 * The pool snapshot is taken once lucky's boot "tools" phase settles (builtin
 * discovery + MCP connect). Tools added later at runtime (e.g. `mcp add`)
 * are not re-projected.
 */

import type { Context } from '@deepseek-ai/cordis';
import type { ToolCallKind, ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { StructuredTool } from '@langchain/core/tools';
import { zodToJsonSchema } from 'zod-to-json-schema';
import z from '@deepseek-ai/schemastery';
import { tools as luckyToolPool, toolMeta } from 'lucky/dist/agents/core/tool-registry.js';
import type { ToolMeta } from 'lucky/dist/agents/core/tool.js';
import { getBootState, onBootState } from 'lucky/dist/services/bootstrap/state.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-tools-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — projection is unconditional). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Resolve once lucky's boot "tools" phase has settled (ready or failed). */
function whenToolsSettled(): Promise<void> {
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    const check = (): boolean => {
      const p = getBootState().phases['tools'];
      if (p && (p.status === 'ready' || p.status === 'failed')) {
        off?.();
        resolve();
        return true;
      }
      return false;
    };
    off = onBootState(() => {
      check();
    });
    check();
  });
}

/** Convert a tool's zod schema to a plain JSON Schema object for dsh.
 *  Falls back to an empty open object — a tool whose schema fails to
 *  convert still registers (raw tools own their input validation). */
function jsonSchemaOf(t: StructuredTool): Record<string, unknown> {
  try {
    const { $schema: _drop, ...rest } = zodToJsonSchema(t.schema as never, { target: 'openApi3' }) as Record<
      string,
      unknown
    >;
    void _drop;
    return rest;
  } catch {
    return { type: 'object', properties: {} };
  }
}

/** Map lucky's ToolMeta render hints onto a dsh pending-call card. */
function presentCallOf(toolName: string, meta: ToolMeta | undefined, args: unknown): ToolCallView | undefined {
  const a = (args ?? {}) as Record<string, unknown>;
  const label =
    meta?.customLabel?.(a) ||
    (meta?.displayKeys ?? [])
      .map((k) => String(a[k] ?? ''))
      .filter(Boolean)
      .join(' ');
  const kind: ToolCallKind =
    toolName === 'bash' ? 'execute' : meta?.mutates ? 'edit' : meta?.readOnly ? 'read' : 'other';
  const title = toolName;
  return { card: 'generic', title: label ? `${title} (${label})` : title, kind, ...(label ? { rawInput: label } : {}) };
}

/** Adapt one lucky StructuredTool to a dsh ToolDefinition. Execution reuses
 *  the lucky implementation (`t.invoke`) — sessionId falls back to lucky's
 *  default session, cancellation forwards `exec.signal`. */
function toDefinition(t: StructuredTool): ToolDefinition {
  const meta = toolMeta[t.name];
  return {
    name: t.name,
    description: t.description || '',
    parameters: jsonSchemaOf(t),
    output: {
      // lucky tools return model-facing strings; the value passes through
      // unconstrained and renders as one text block.
      schema: {},
      render: (_args: unknown, value: unknown) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
      ],
    },
    async execute(args: unknown, exec) {
      return await t.invoke(args as never, { signal: exec.signal });
    },
    presentCall: (args: unknown) => presentCallOf(t.name, meta, args),
  };
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Waits for the
 * tool pool, then registers every lucky-only tool into `ctx.tools`.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    const disposers: Array<() => void> = [];
    let active = true;
    void (async () => {
      await whenToolsSettled();
      let registered = 0;
      let skipped = 0;
      for (const t of [...luckyToolPool]) {
        if (!active) return;
        // The reserved Code Mode transport can never be registered, and a
        // name a dsh shipped tool already owns is left to that tool.
        if (t.name === 'run_code' || ctx.tools.get(t.name)) {
          skipped++;
          continue;
        }
        try {
          disposers.push(ctx.tools.register(toDefinition(t)));
          registered++;
        } catch (e: any) {
          log.warn({ tool: t.name, err: e?.message ?? String(e) }, 'dsh tool registration failed');
        }
      }
      log.info({ registered, skipped }, 'lucky tool pool projected into dsh tools registry');
    })();
    return () => {
      active = false;
      for (const d of disposers.splice(0)) d();
    };
  }, 'lucky-tools.apply()');
}
