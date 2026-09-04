/**
 * Lucky tool-scheduler plugin — dsh-native registration of lucky's scheduler
 * tools (`cron_list`, `cron_create`, `cron_delete`, `stop_task`, `task_list`,
 * `task_create`, `task_update`, `task_delete`). The implementation objects stay in lucky's own module graph (a real module edge, not a copy); this side
 * owns only the ctx.tools registration, the schema projection, and the
 * pending-call card hints. When a dsh-shipped tool already owns a registered
 * name, that definition keeps the slot and nothing registers here.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ToolCallKind, ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { StructuredTool } from '@langchain/core/tools';
import z from '@deepseek-ai/schemastery';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { cronListTool } from 'lucky/dist/agents/tools/scheduler/cron.tool.js';
import { cronAddTool } from 'lucky/dist/agents/tools/scheduler/cron.tool.js';
import { cronRemoveTool } from 'lucky/dist/agents/tools/scheduler/cron.tool.js';
import { stopTaskTool } from 'lucky/dist/agents/tools/scheduler/stop-task.tool.js';
import { taskListTool } from 'lucky/dist/agents/tools/scheduler/task.tool.js';
import { taskCreateTool } from 'lucky/dist/agents/tools/scheduler/task.tool.js';
import { taskUpdateTool } from 'lucky/dist/agents/tools/scheduler/task.tool.js';
import { taskDeleteTool } from 'lucky/dist/agents/tools/scheduler/task.tool.js';
import { toolMeta, type ToolMeta } from 'lucky/dist/agents/core/tool.js';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tool-scheduler';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({});

export interface ResolvedConfig extends Record<string, unknown> {}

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
 * Plugin apply function — called by dsh when the aggregate mounts this
 * plugin (or by a loader row once per-tool rows replace the aggregate).
 */
export function apply(ctx: Context, _config?: ResolvedConfig): void {
  // A dsh-shipped definition (or any other plugin) keeps an already-taken
  // slot; the reserved Code Mode transport can never be registered.
  for (const t of [cronListTool, cronAddTool, cronRemoveTool, stopTaskTool, taskListTool, taskCreateTool, taskUpdateTool, taskDeleteTool]) {
    if (t.name === 'run_code' || ctx.tools.get(t.name)) continue;
    ctx.tools.register(toDefinition(t));
  }
}
