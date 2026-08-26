/**
 * Lucky-mcp plugin — receives snapshots of lucky's live external-MCP pool
 * (pushed from src/services/mcp through the `luckyMcpBridge` service) and
 * mirrors them onto `ctx.tools` under the qualified names lucky already
 * assigned (`mcp__<server>__<raw>`). Connection ownership stays with lucky's
 * MultiServerMCPClient — this side owns only registry presentation, per-call
 * forwarding, and generation teardown.
 *
 * The bridge is a Service, not a startup read: lucky's module graph and the
 * plugin's are separate instances (tsx src vs dist closure), so state flows
 * one way — lucky pushes a plain snapshot after every pool mutation, and an
 * absent/stale snapshot simply means the previous generation stays live.
 */

import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-mcp';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const;

/** Plugin configuration schema (no options — lucky's push cadence drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Plain snapshot of one server's live tools (structural — no shared module
 *  with lucky; see src/services/mcp/dsh-bridge.ts for the producer side). */
interface McpServerSnapshot {
  serverId: string;
  serverName: string;
  tools: Array<{
    /** Qualified public name (`mcp__<server>__<raw>`) lucky already assigned. */
    name: string;
    rawName: string;
    description: string;
    parameters: Record<string, unknown>;
    invoke: (args: unknown, signal: AbortSignal) => Promise<unknown>;
  }>;
}

/** Registry bridge service — the push target lucky's MCP module resolves
 *  through `ctx.get("luckyMcpBridge")`. */
class LuckyMcpBridge extends Service {
  /** Live disposers per server id — one generation per server, swapped whole. */
  private readonly generations = new Map<string, Array<() => void>>();

  constructor(ctx: Context) {
    super(ctx, 'luckyMcpBridge');
  }

  /** Swap every snapshot server to its new generation; servers absent from
   *  the snapshot are unregistered (add/edit/toggle/disconnect all funnel
   *  through full-pool snapshots, so absence means gone). */
  syncAll(servers: McpServerSnapshot[]): void {
    const seen = new Set<string>();
    for (const s of servers) {
      seen.add(s.serverId);
      this.swap(s);
    }
    for (const [id, disposers] of this.generations) {
      if (!seen.has(id)) {
        for (const d of disposers.splice(0)) d();
        this.generations.delete(id);
      }
    }
  }

  /** Replace one server's generation: tear the old down, register the new. */
  private swap(s: McpServerSnapshot): void {
    for (const d of this.generations.get(s.serverId)?.splice(0) ?? []) d();
    const disposers: Array<() => void> = [];
    for (const t of s.tools) {
      const definition: ToolDefinition = {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        output: {
          // lucky tools return model-facing strings; pass through as one
          // text block, unconstrained canonical value.
          schema: {},
          render: (_args, value) => [
            { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
          ],
        },
        async execute(args, exec) {
          return await t.invoke(args, exec.signal);
        },
      };
      try {
        disposers.push(this.ctx.tools.register(definition));
      } catch (e) {
        this.ctx.logger.warn(`lucky-mcp(${s.serverName}): register ${t.name} failed: ${String(e)}`);
      }
    }
    this.generations.set(s.serverId, disposers);
  }
}

/**
 * Plugin apply function — publishes the bridge service on the dsh tree.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckyMcpBridge(ctx);
    // Service disposal unwinds the bridge registration with the fiber.
    return () => {};
  }, 'lucky-mcp.apply()');
}
