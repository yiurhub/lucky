// MCP API — the configured servers, their probe state, and CRUD over
// /api/v1/mcp. `needsAuth` rides both branches of a write: a 401/403 verdict
// on a failed write, or a parked (auth: oauth) entry that saved and awaits the
// authorization flow.
import type { BackendEnvelope, McpPreview, RegistryHit, RegistrySource } from '@lucky/contracts/types.js'
import { restEnvelope, restGet, restVerdict, restWrite } from './rest'

/** One MCP server row. */
export interface McpServer {
  id: string
  name: string
  /** Empty on a remote entry — the two transports share one row shape. */
  command: string
  args: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  auth?: string
  status: string
  toolCount: number
  lastError?: string
  needsAuth?: boolean
  enabled: boolean
  source?: 'ipc' | 'config'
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

/** Force a re-probe of every server and refresh the backend's status cache.
 *  Slow; the panel triggers it on first mount and after add/remove. */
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
    `/api/v1/mcp/${id}`,
    body,
  )
}

export function removeMcpServer(id: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/mcp/${id}`)
}

/** Probe one server. A fetch-layer failure (status 0) is this app not reaching
 *  its own backend — a different story from the probe's verdict about the MCP
 *  endpoint, so the two are reported apart. */
export async function testMcpServer(id: string): Promise<{
  ok: boolean
  backendDown?: boolean
  needsAuth?: boolean
  error?: string
  latencyMs?: number
}> {
  const r = await restWrite<{ ok: boolean; error?: string; latencyMs?: number; needsAuth?: boolean }>(
    'POST',
    `/api/v1/mcp/${id}/test`,
    {},
  )
  if (!r.ok) {
    return {
      ok: false,
      backendDown: r.status === 0,
      needsAuth: r.needsAuth,
      error: r.error ?? (r.status === 0 ? '后端不可达' : '连接失败'),
    }
  }
  return r.data
}

/** Start the backend's OAuth flow for a parked server. Answers as soon as the
 *  flow is launched; the panel re-polls until the server stops reporting needsAuth. */
export function authenticateMcpServer(id: string) {
  return restWrite<{ ok: boolean; status?: string }>('POST', `/api/v1/mcp/${encodeURIComponent(id)}/auth`, {})
}

/** Probe a remote endpoint before it is saved. The verdict IS the payload —
 *  the route answers 502 exactly when the verdict is interesting — so this
 *  reads the body whatever the status. */
export async function testMcpUrl(body: { url: string; headers?: Record<string, string> }): Promise<{
  ok: boolean
  latencyMs?: number
  serverInfo?: { name?: string; version?: string }
  needsAuth?: boolean
  error?: string
}> {
  const verdict = await restVerdict<{
    ok: boolean
    latencyMs?: number
    serverInfo?: { name?: string; version?: string }
    needsAuth?: boolean
    error?: string
  }>('POST', '/api/v1/mcp/test', body)
  return verdict ?? { ok: false, error: '后端不可达' }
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
