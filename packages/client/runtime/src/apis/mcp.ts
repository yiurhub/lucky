// MCP API — the connected agent's MCP servers, their live state, and CRUD,
// straight over dsh's Remote gateway (the mcp service on the host tree).
import type { BackendEnvelope, McpPreview, RegistryHit, RegistrySource, SearchSourceError } from '@lucky/contracts/types.js'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

/** One MCP server row. */
export interface McpServer {
  id: string
  name: string
  /** Empty on a remote entry — the two transports share one row shape. */
  command: string
  args: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  auth?: string
  status: string
  toolCount: number
  lastError?: string
  needsAuth?: boolean
  /** Engine-reported OAuth attempt phase while one exists. */
  authPhase?: string
  enabled: boolean
  /** `settings` = configured through this console; `plugin` = registered by
   *  an installed agent plugin (read-only). */
  source?: 'settings' | 'plugin'
}

/** Add and update share one body: a stdio command or a remote endpoint. */
export type McpBody =
  | { name: string; command: string; args: string[]; env?: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }

async function serverList(method: string): Promise<McpServer[]> {
  const r = await invokeOrNull<{ servers: McpServer[] }>(method)
  return r?.servers ?? []
}

export const listMcpServers = (): Promise<McpServer[]> => serverList('mcp.listServers')

/** Rebuild every server from its current entry (engine restart). */
export const refreshMcpServers = (): Promise<McpServer[]> => serverList('mcp.refresh')

export function toggleMcpServer(id: string, enabled: boolean) {
  return invokeEnvelope<{ ok: boolean }>('mcp.toggleServer', { id, enabled })
}

export function addMcpServer(body: McpBody) {
  return invokeEnvelope<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean }>(
    'mcp.addServer',
    { ...body },
  )
}

/** Edit an existing server. */
export function updateMcpServer(id: string, body: McpBody) {
  return invokeEnvelope<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean }>(
    'mcp.updateServer',
    { id, ...body },
  )
}

export function removeMcpServer(id: string) {
  return invokeEnvelope<{ ok: boolean }>('mcp.removeServer', { id })
}

/** Start the agent layer's OAuth flow for a parked server; the host opens the
 *  attempt's browser page as soon as the engine publishes its URL. */
export function authenticateMcpServer(id: string) {
  return invokeEnvelope<{
    ok: boolean
    status?: string
    phase?: string
    authorizationUrl?: string
    lastError?: string
  }>('mcp.authorizeServer', { id })
}

export async function searchMcp(q: string): Promise<{ results: RegistryHit[]; errors?: SearchSourceError[] } | null> {
  return invokeOrNull('mcp.search', { q })
}

export async function mcpSources(): Promise<RegistrySource[]> {
  const r = await invokeOrNull<{ sources: RegistrySource[] }>('mcp.sources')
  return r?.sources ?? []
}

/** Pre-install preview — registry entry detail with the resolved spec. */
export function previewMcp(id: string, registryId?: string): Promise<BackendEnvelope<McpPreview>> {
  return invokeEnvelope<{ preview: McpPreview }>('mcp.preview', { id, registryId }).then(r =>
    r.ok ? { ok: true, data: r.data.preview } : r,
  )
}
