// Tools API — the catalog a turn binds, and the per-tool enable switch, over
// dsh's Remote gateway (the toolCatalog service on the host tree).
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

/** One row of the tool catalog. `enabled` is the persisted toggle, which for
 *  the live2d tools is renderer-side state the backend echoes back. */
export interface Tool {
  name: string
  description: string
  enabled: boolean
  source: 'builtin' | 'skill' | 'live2d' | 'agent' | 'mcp'
  mcpServer?: string
  /** A registration bridge honors the persisted switch. Engine-registered
   *  tools without one (dsh builtins, the memory tool) are read-only rows. */
  toggleable?: boolean
}

/** The catalog plus the `enabled` map. Both are returned: the map is the source
 *  of truth for renderer-side (live2d) tool state, which the `tools` array
 *  does not carry. */
export async function listTools(): Promise<{ tools: Tool[]; enabled: Record<string, boolean> }> {
  const r = await invokeOrNull<{ tools: Tool[]; enabled: Record<string, boolean> }>('toolCatalog.listTools')
  return { tools: r?.tools ?? [], enabled: r?.enabled ?? {} }
}

export function toggleTool(name: string, enabled: boolean) {
  return invokeEnvelope<{ ok: boolean }>('toolCatalog.toggleTool', { name, enabled })
}
