/** dsh-side MCP pool projection — pushes the live external-MCP tool pool to
 *  the `luckyMcpBridge` service on the embedded dsh tree after every pool
 *  mutation. The plugin owns registry presentation; this side owns only
 *  snapshot construction (plain structural data + invoke closures, so the
 *  plugin's separate module instance never holds a stale lucky singleton).
 *  Contained: every failure logs and leaves lucky's own chat path untouched. */

import { createRequire } from 'node:module';
import { getManagedTools } from '@/services/mcp/index.js';
import { getDshContext, isDshHostReady } from '@/dsh/host.js';
import logger from '@/utils/logger.js';

const log = logger('mcp-dsh-bridge');
const require = createRequire(import.meta.url);

interface BridgeService {
  syncAll(
    servers: Array<{
      serverId: string;
      serverName: string;
      tools: Array<{
        name: string;
        rawName: string;
        description: string;
        parameters: Record<string, unknown>;
        invoke: (args: unknown, signal: AbortSignal) => Promise<unknown>;
      }>;
    }>
  ): void;
}

/** Convert one qualified StructuredTool back into (serverId, rawName) parts.
 *  The pool stamps `_mcpServer`/`_mcpServerId`/`_mcpTool` at connect time —
 *  those are authoritative; the name prefix is display-only. */
function partsOf(t: any): { serverId: string; serverName: string; rawName: string } | null {
  if (!t?._mcpServerId || !t?._mcpTool) return null;
  return {
    serverId: String(t._mcpServerId),
    serverName: String(t._mcpServer ?? t._mcpServerId),
    rawName: String(t._mcpTool),
  };
}

/** Best-effort JSON Schema of a tool's zod schema for the dsh registry.
 *  Falls back to an open object — execution validates on lucky's side. */
function schemaOf(t: any): Record<string, unknown> {
  try {
    const { zodToJsonSchema } = require('zod-to-json-schema') as typeof import('zod-to-json-schema');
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

/** Push the current pool snapshot to the dsh bridge. Called by the MCP module
 *  after boot connect / add / toggle / disconnect. Fire-and-forget: the host
 *  may not be up yet (boot ordering is independent) — that's fine, the next
 *  mutation re-pushes. */
export async function pushMcpPoolToDsh(): Promise<void> {
  try {
    if (!isDshHostReady()) return;
    const ctx = await getDshContext();
    const bridge = ctx.get('luckyMcpBridge') as BridgeService | undefined;
    if (!bridge) return;
    const byServer = new Map<
      string,
      {
        serverId: string;
        serverName: string;
        tools: NonNullable<Parameters<BridgeService['syncAll']>[0][number]['tools']>;
      }
    >();
    for (const t of getManagedTools()) {
      const parts = partsOf(t);
      if (!parts) continue;
      let entry = byServer.get(parts.serverId);
      if (!entry) {
        entry = { ...parts, tools: [] };
        byServer.set(parts.serverId, entry);
      }
      const tool = t as any;
      entry.tools.push({
        name: tool.name,
        rawName: parts.rawName,
        description: tool.description ?? '',
        parameters: schemaOf(tool),
        invoke: async (args: unknown, signal: AbortSignal) => await tool.invoke(args ?? {}, { signal }),
      });
    }
    bridge.syncAll([...byServer.values()]);
  } catch (e: any) {
    log.debug({ err: e?.message ?? String(e) }, 'push mcp pool to dsh failed');
  }
}
