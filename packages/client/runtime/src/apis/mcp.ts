// MCP API — the connected agent's MCP servers, their live state, and CRUD
// over /api/v1/mcp. `needsAuth` rides both branches of a write: a 401/403
// verdict on a failed write, or an OAuth entry that saved and awaits the
// authorization flow.
import type { BackendEnvelope, McpPreview, RegistryHit, RegistrySource } from '@lucky/contracts/types.js'
import { restEnvelope, restGet, restWrite } from './rest'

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

async function serverList(path: string): Promise<McpServer[]> {
  const r = await restGet<{ servers: McpServer[] }>(path)
  return r?.servers ?? []
}

export const listMcpServers = (): Promise<McpServer[]> => serverList('/api/v1/mcp')

/** Rebuild every server from its current entry (engine restart). */
export const refreshMcpServers = (): Promise<McpServer[]> => serverList('/api/v1/mcp/refresh')

export function toggleMcpServer(id: string, enabled: boolean) {
  return restWrite<{ ok: boolean }>('POST', `/api/v1/mcp/${encodeURIComponent(id)}/toggle`, { enabled })
}

export function addMcpServer(body: McpBody) {
  return restWrite<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean }>(
    'POST',
    '/api/v1/mcp',
    body,
  )
}

/** Edit an existing server. Implemented as remove+add on the backend; a renamed
 *  server's old connection is torn down and the new spec wired under the new name. */
export function updateMcpServer(id: string, body: McpBody) {
  return restWrite<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean }>(
    'PUT',
    `/api/v1/mcp/${encodeURIComponent(id)}`,
    body,
  )
}

export function removeMcpServer(id: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/mcp/${encodeURIComponent(id)}`)
}

/** Start the agent layer's OAuth flow for a parked server; the host opens the
 *  attempt's browser page as soon as the engine publishes its URL. */
export function authenticateMcpServer(id: string) {
  return restWrite<{
    ok: boolean
    status?: string
    phase?: string
    authorizationUrl?: string
    lastError?: string
  }>('POST', `/api/v1/mcp/${encodeURIComponent(id)}/auth`, {})
}

export async function searchMcp(q: string): Promise<{ results: RegistryHit[]; error?: string } | null> {
  return restGet(`/api/v1/mcp/search?q=${encodeURIComponent(q)}`)
}

export async function mcpSources(): Promise<RegistrySource[]> {
  const r = await restGet<{ sources: RegistrySource[] }>('/api/v1/mcp/sources')
  return r?.sources ?? []
}

/** Pre-install preview — registry entry detail with the resolved spec. */
export function previewMcp(id: string, registryId?: string): Promise<BackendEnvelope<McpPreview>> {
  const params = new URLSearchParams({ id })
  if (registryId) params.set('registryId', registryId)
  return restEnvelope<{ preview: McpPreview }>(`/api/v1/mcp/preview?${params.toString()}`).then(r =>
    r.ok ? { ok: true, data: r.data.preview } : r,
  )
}
