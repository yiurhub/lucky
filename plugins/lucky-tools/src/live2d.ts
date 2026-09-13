/**
 * Live2D tools — dsh-native registration. The tools themselves live in the
 * desktop app's renderer/live2d/tools.ts, one const per tool, which this module
 * reads without their stage dependency; each row below is that const projected
 * through the same `toDefinition` lucky's other tools use. The build compiles
 * that file into this package's lib — the packaged backend ships the server
 * dist plus the plugin libs, never the desktop tree.
 * It mounts as a child fiber of this package's aggregate row.
 *
 * Registration is what makes a tool model-visible, so the settings toggle is
 * applied here rather than on a request: a tool disabled in ~/.lucky/tools.json
 * is simply not registered, and the tools route pushes a re-sync through the
 * bridge service on every toggle.
 * The pet renderer keeps executing the calls — the host-side body reports
 * that and nothing else.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import type { ToolCallKind, ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import { toJSONSchema } from 'zod';
import { LIVE2D_TOOLS } from '../../../apps/desktop/renderer/live2d/tools.js';
import { getLuckyDir } from 'lucky/dist/config/defaults.js';
import { toolMeta, type LuckyTool, type ToolMeta } from 'lucky/dist/tools/core.js';

/** Child-plugin name — this module's own identity, not a package. */
export const name = '@lucky/dsh-tools/live2d';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({});

export interface ResolvedConfig extends Record<string, unknown> {}

/** The model-facing parameter schema for one tool. The declarations carry zod
 *  schemas and this module compiles into the same lib, so both read the same
 *  zod — the workspace's own, whose emitter is used here (zod-to-json-schema
 *  reads only the zod 3 shape and would hand dsh an empty object). */
function jsonSchemaOf(t: LuckyTool): Record<string, unknown> {
  const schema = toJSONSchema(t.schema as never, { target: 'openapi-3.0', io: 'input' });
  // The emitter's result carries a Standard-Schema carrier object under its own
  // `~standard` key, which is not lossless JSON — dsh refuses to project any
  // tool whose parameters contain one (the console then reads no tools at all).
  return JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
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

/** Adapt one lucky tool to a dsh ToolDefinition. The body is the lucky
 *  implementation, which for these tools reports client execution. */
function toDefinition(t: LuckyTool): ToolDefinition {
  const meta = toolMeta[t.name];
  return {
    name: t.name,
    description: t.description || '',
    parameters: jsonSchemaOf(t),
    output: {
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

/** The `enabled` map from lucky's tool store; an absent file or entry reads
 *  as enabled, the same rule the tools route reports. */
async function enabledMap(): Promise<Record<string, boolean>> {
  try {
    const raw = await readFile(join(getLuckyDir(), 'tools.json'), 'utf-8');
    return (JSON.parse(raw) as { enabled?: Record<string, boolean> }).enabled ?? {};
  } catch {
    return {};
  }
}

/** Registration bridge — lucky's tools route calls `sync()` after a toggle.
 *  Registration IS model visibility, so a disabled stage tool has to leave the
 *  catalog here rather than be filtered per request; a service (not a bus
 *  event) because the route and this plugin can load different copies of
 *  lucky's own modules. */
class Live2dToolSet extends Service {
  private readonly live = new Map<string, () => void>();

  constructor(ctx: Context) {
    super(ctx, 'luckyLive2dTools');
  }

  /** Register every tool the store leaves enabled, drop the ones it turned
   *  off, and leave a name a dsh-shipped definition already owns alone. */
  async sync(): Promise<void> {
    const enabled = await enabledMap();
    for (const t of LIVE2D_TOOLS) {
      const on = enabled[t.name] ?? true;
      const disposer = this.live.get(t.name);
      if (on && !disposer && !this.ctx.tools.get(t.name)) {
        this.live.set(t.name, this.ctx.tools.register(toDefinition(t)));
      } else if (!on && disposer) {
        this.live.delete(t.name);
        disposer();
      }
    }
  }

  /** The declared tools as name + description. The tools route reads this for
   *  the console's grouping and for the rows of tools the store has turned
   *  off: an unregistered tool is absent from the dsh registry, so the
   *  declarations are the only place left to list it from. */
  list(): Array<{ name: string; description: string }> {
    return LIVE2D_TOOLS.map((t) => ({ name: t.name, description: t.description }));
  }

  /** Drop every registration this set owns (fiber disposal). */
  stop(): void {
    for (const disposer of this.live.values()) disposer();
    this.live.clear();
  }
}

/**
 * Plugin apply function — called by dsh when the aggregate mounts this
 * plugin. Registration follows the store at apply and on every settings
 * toggle, which the tools route pushes through the bridge service.
 */
export function apply(ctx: Context, _config?: ResolvedConfig): void {
  ctx.effect(() => {
    const tools = new Live2dToolSet(ctx);
    tools.sync().catch((e: unknown) => ctx.logger.warn(`lucky-tool-live2d: sync failed: ${String(e)}`));
    return () => tools.stop();
  }, 'lucky-tools.live2d');
}
