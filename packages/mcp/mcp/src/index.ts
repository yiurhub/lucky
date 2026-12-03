import { errorMessage } from '@lucky/util-core/errors.js'
// External MCP — lucky's console surface over the connected AGENT's MCP layer.
//
// lucky owns no MCP runtime: the agent adapter implements `AgentMcpService`
// (`ctx.mcp`) in its own terms — for dsh that is its mcp-manager row, which
// mounts servers, persists entries, registers tools on ctx.tools as
// `mcp__<server>__<tool>` and runs OAuth. This module is only the console's
// side of that seam: list rows, write entries, probe, restart, authorize.
// A legacy ~/.lucky/mcp.json (and config.json's retired `mcpServers` seed) is
// imported once through the same service and then retired.

import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { getAgentContext, getAgentRuntimeInfo, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type { AgentMcpEntry, AgentMcpServer, AgentMcpService } from '@lucky/agent-contract'
import { dispatch, EVENTS } from '@lucky/events'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig, writeConfig } from '@lucky/settings/store.js'
import { openDefaultBrowser } from '@lucky/util-core/browser.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('mcp')

export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/

/** Host-tree generation whose status stream is already relayed. Keyed by the
 *  engine's generation, never by the service object: Cordis hands out a fresh
 *  traceable proxy per `ctx.mcp` access, so a subscription cached by identity
 *  was re-added on every request and amplified each status event into a fetch
 *  storm. One relay per booted tree, re-armed after a supervised restart. */
let relayedGeneration: number | undefined

function ensureRelay(svc: AgentMcpService): void {
  if (!svc.watch) return
  const generation = getAgentRuntimeInfo().generation
  if (relayedGeneration === generation) return
  relayedGeneration = generation
  svc.watch(() => {
    // Trigger only — panels re-read over HTTP, so credentials in entries
    // never ride the broadcast.
    dispatch(EVENTS.MCP_STATUS_CHANGED, {})
  })
}

/** The engine's MCP seam, or undefined while the host is down / the engine
 *  declares no MCP support. */
async function mcpService(): Promise<AgentMcpService | undefined> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    const ctx = await getAgentContext()
    const svc = ctx.mcp
    if (svc) ensureRelay(svc)
    return svc
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'agent MCP service unavailable')
    return undefined
  }
}

async function requireMcpService(): Promise<AgentMcpService> {
  const svc = await mcpService()
  if (!svc) throw new Error('agent runtime has no MCP service')
  return svc
}

export interface AgentMcpServerRow {
  id: string
  name: string
  transport: string
  command: string
  args: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  auth?: 'oauth'
  status: string
  toolCount: number
  lastError?: string
  needsAuth?: boolean
  /** Engine-reported OAuth attempt phase, while one exists. */
  authPhase?: string
  enabled: boolean
  /** `settings` = configured through this console (writable); `plugin` = a
   *  server the agent's own plugin registered (read-only here). */
  source: 'settings' | 'plugin'
}

/** Every server the agent layer knows, configured first. Reads the engine's
 *  live state — no probe, no reconnect. */
export async function listAgentMcpServers(): Promise<AgentMcpServerRow[]> {
  const svc = await mcpService()
  if (!svc) return []
  return (await svc.list()).map((s) => {
    const entry = s.entry
    return {
      id: s.name,
      name: s.name,
      transport: entry?.transport ?? 'stdio',
      command: entry?.command ?? '',
      args: entry?.args ?? [],
      ...(entry?.env && Object.keys(entry.env).length ? { env: entry.env } : {}),
      ...(entry?.cwd ? { cwd: entry.cwd } : {}),
      ...(entry?.url ? { url: entry.url } : {}),
      ...(entry?.headers && Object.keys(entry.headers).length ? { headers: entry.headers } : {}),
      ...(entry?.oauth !== undefined ? { auth: 'oauth' as const } : {}),
      status: s.status,
      toolCount: s.toolCount,
      ...(s.lastError ? { lastError: s.lastError } : {}),
      ...(s.needsAuth ? { needsAuth: true } : {}),
      ...(s.authorization ? { authPhase: s.authorization.phase } : {}),
      enabled: entry?.enabled !== false,
      source: entry ? 'settings' : 'plugin',
    }
  })
}

/** Watch the engine's server list and announce every change on lucky's bus.
 *  Runs once per host boot; the disposer is the engine's own effect. The
 *  event is a trigger only — panels refetch over the authenticated HTTP API,
 *  so credentials carried by server entries never ride the broadcast. */

/** Server names for the tools route's `mcp__<server>__` attribution. Never
 *  throws; a down host lists nothing. */
export async function agentMcpServerNames(): Promise<string[]> {
  try {
    return (await listAgentMcpServers()).map(s => s.name)
  } catch {
    return []
  }
}

export type AddBody =
  | { name: string; command: string; args?: string[]; env?: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }

/** Console add/edit body → engine-neutral entry. OAuth is an opaque engine
 *  concern; the adapter assigns its own stable credential identity. */
function entryOf(payload: AddBody): AgentMcpEntry {
  if (!MCP_SERVER_NAME.test(payload.name)) {
    throw new Error('server 名称只能是 1-32 位字母、数字、_ 或 -')
  }
  if ('command' in payload) {
    return {
      transport: 'stdio',
      command: payload.command,
      args: payload.args ?? [],
      env: payload.env ?? {},
    }
  }
  const oauth = payload.auth === 'oauth'
  if (oauth && payload.headers && Object.keys(payload.headers).some(k => k.toLowerCase() === 'authorization')) {
    throw new Error('OAuth 与静态 Authorization header 不能同时配置')
  }
  return {
    transport: 'streamable-http',
    url: payload.url,
    headers: payload.headers ?? {},
    ...(oauth ? { oauth: {} } : {}),
  }
}

/** A probe answer meaning "alive but unauthenticated" — the panel offers the
 *  authorization affordance instead of a dead end. */
function looksUnauthorized(probe: { needsAuth?: boolean; error?: string }): boolean {
  return probe.needsAuth === true ||
    !!probe.error && /401|403|unauthori[sz]ed|authorization required/i.test(probe.error)
}

export interface AgentMcpWriteResult {
  status: string
  toolCount: number
  error?: string
  needsAuth?: boolean
}

/** Save one entry. The agent layer's manager mounts it and reports the
 *  connection through its own status stream; lucky never opens a verification
 *  connection of its own — the server would see two clients per add. */
export async function addAgentMcpServer(payload: AddBody): Promise<AgentMcpWriteResult> {
  const svc = await requireMcpService()
  if ((await svc.list()).some(s => s.name === payload.name)) {
    throw new Error('MCP server with this name already exists')
  }
  const entry = entryOf(payload)
  await svc.add(payload.name, entry)
  return entry.oauth !== undefined
    ? { status: 'idle', toolCount: 0, needsAuth: true }
    : { status: 'connecting', toolCount: 0 }
}

/** Replace (or rename) one configured entry; the manager reconnects it and
 *  reports through the status stream. */
export async function updateAgentMcpServer(id: string, payload: AddBody): Promise<AgentMcpWriteResult> {
  const svc = await requireMcpService()
  const rows = await svc.list()
  const previous = rows.find(s => s.name === id)
  if (!previous?.entry) throw new Error('MCP server not found')
  if (id !== payload.name && rows.some(s => s.name === payload.name)) {
    throw new Error('MCP server with this name already exists')
  }
  const entry = entryOf(payload)
  await svc.update(payload.name, entry, id)
  return entry.oauth !== undefined
    ? { status: 'idle', toolCount: 0, needsAuth: true }
    : { status: 'connecting', toolCount: 0 }
}

export async function removeAgentMcpServer(id: string): Promise<void> {
  await (await requireMcpService()).remove(id)
}

export async function setAgentMcpServerEnabled(id: string, enabled: boolean): Promise<void> {
  await (await requireMcpService()).setEnabled(id, enabled)
}

export interface AgentMcpProbe {
  ok: boolean
  latencyMs?: number
  toolCount?: number
  serverInfo?: { name?: string; version?: string }
  needsAuth?: boolean
  error?: string
}

/** Probe one configured server (disabled entries included). */
export async function probeAgentMcpServer(id: string): Promise<AgentMcpProbe> {
  const svc = await mcpService()
  if (!svc) return { ok: false, error: 'agent runtime is not ready' }
  if (!(await svc.list()).some(s => s.name === id)) return { ok: false, error: 'MCP server not found' }
  const probe = await svc.probe(id)
  const needsAuth = looksUnauthorized(probe)
  return probe.ok
    ? {
      ok: true,
      latencyMs: probe.durationMs,
      toolCount: probe.toolCount ?? 0,
      ...(probe.serverInfo ? { serverInfo: probe.serverInfo } : {}),
    }
    : {
      ok: false,
      latencyMs: probe.durationMs,
      needsAuth,
      error: probe.error ?? '连接失败',
    }
}

/** Rebuild every configured server from its current entry (fresh reconnect
 *  budget). Per-server failures are logged, never fatal. */
export async function restartAgentMcpServers(): Promise<void> {
  const svc = await mcpService()
  if (!svc) return
  try {
    await svc.restart()
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'mcp restart failed')
  }
}

export interface AgentMcpAuth {
  id?: string
  phase: string
  authorizationUrl?: string
  lastError?: string
}

/** Attempt phases that can never produce a browser page any more. */
const AUTH_TERMINAL = new Set(['authorized', 'cancelled', 'failed'])

/** Attempt ids whose URL waiter is already attached — repeated clicks join the
 *  same attempt instead of opening a second page when the URL appears. Keyed by
 *  the engine's attempt id (stable across joins; a new attempt gets a new id),
 *  never by the service object: Cordis hands out a fresh traceable proxy per
 *  access, so service identity cannot key anything. */
const authOpeners = new Set<string>()

/** Start or join the engine's OAuth attempt and hand its browser page to the
 *  OS as soon as the engine publishes it — on the engine's own watch stream,
 *  with no timer and no client-side popup race. Returns immediately with the
 *  attempt's current view; the engine owns the flow from here. */
export async function startAgentMcpAuthorization(id: string): Promise<AgentMcpAuth> {
  const svc = await requireMcpService()
  if (!(await svc.list()).some(s => s.name === id)) throw new Error('MCP server not found')
  const view = await svc.authorize(id)
  if (view.authorizationUrl) {
    void openDefaultBrowser(view.authorizationUrl)
    return view
  }
  const watch = svc.watch?.bind(svc)
  const attempt = view.id
  if (!watch || !attempt || authOpeners.has(attempt)) return view
  authOpeners.add(attempt)
  let dispose: () => void = () => {}
  const lookup = (rows: AgentMcpServer[]): AgentMcpAuth | undefined =>
    rows.find(r => r.name === id)?.authorization
  const settle = (current: AgentMcpAuth | undefined): void => {
    if (!current) return
    if (current.authorizationUrl) {
      authOpeners.delete(attempt)
      dispose()
      void openDefaultBrowser(current.authorizationUrl)
    } else if (AUTH_TERMINAL.has(current.phase)) {
      authOpeners.delete(attempt)
      dispose()
    }
  }
  dispose = watch((rows) => { settle(lookup(rows)) })
  // One immediate read for a URL the engine published between authorize() and
  // the subscription; after this the watch stream is the only source.
  void svc.list().then((rows) => { settle(lookup(rows)) }).catch(() => undefined)
  return view
}

// ── Legacy import ──────────────────────────────────────────────────
// One boot, one migration: the retired ~/.lucky/mcp.json (plus the removed
// config.json `mcpServers` seed) becomes engine MCP entries. The file is
// renamed after every entry landed, so a failed write retries next boot.

interface LegacyEntry {
  id?: string
  name: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  auth?: string
  enabled?: boolean
}

function readLegacyFile(): { entries: LegacyEntry[]; file: string } {
  const file = join(getLuckyDir(), 'mcp.json')
  if (!existsSync(file)) return { entries: [], file }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as {
      servers?: Array<LegacyEntry & { id?: string }>
      disabled?: string[]
    }
    const disabled = new Set(raw.disabled ?? [])
    const entries = (raw.servers ?? []).map((s) => {
      const name = s.name || s.id || ''
      const { enabled: _e, ...rest } = s
      return { ...rest, name, enabled: !disabled.has(s.id ?? name) }
    }).filter(s => s.name)
    return { entries, file }
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'legacy mcp.json unreadable — skipped')
    return { entries: [], file }
  }
}

function readLegacyConfigSeed(): LegacyEntry[] {
  const raw = JSON.parse(readFileSync(join(getLuckyDir(), 'config.json'), 'utf-8')) as {
    mcpServers?: Record<string, Omit<LegacyEntry, 'name'>>
  }
  return Object.entries(raw.mcpServers ?? {}).map(([name, spec]) => ({ ...spec, name }))
}

/** Sanitise a legacy name into the engine's serverName charset. */
function legacyName(name: string): string | undefined {
  const clean = name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32)
  return clean || undefined
}

function legacyEntryOf(legacy: LegacyEntry): AgentMcpEntry {
  if (legacy.command && !/^https?:\/\//i.test(legacy.command)) {
    return {
      transport: 'stdio',
      command: legacy.command,
      args: legacy.args ?? [],
      env: legacy.env ?? {},
      enabled: legacy.enabled !== false,
    }
  }
  const url = legacy.url ?? (legacy.command && /^https?:\/\//i.test(legacy.command) ? legacy.command.trim() : '')
  return {
    transport: 'streamable-http',
    url,
    headers: legacy.headers ?? {},
    ...(legacy.auth === 'oauth' ? { oauth: {} } : {}),
    enabled: legacy.enabled !== false,
  }
}

/** Import the retired lucky-side MCP stores into the agent layer once and
 *  retire them. Never throws: a broken legacy file must not fail the boot. */
export async function migrateLegacyMcpServers(): Promise<void> {
  try {
    const svc = await mcpService()
    if (!svc) return
    const { entries, file } = readLegacyFile()
    let seed: LegacyEntry[] = []
    try {
      seed = readLegacyConfigSeed()
    } catch {
      // A missing/older config.json is not a migration failure.
    }
    const legacy = [...entries, ...seed]
    if (legacy.length === 0) {
      retireLegacyFile(file)
      return
    }
    const taken = new Set((await svc.list()).map(s => s.name))
    let imported = 0
    let failed = false
    for (const row of legacy) {
      const name = legacyName(row.name)
      if (!name) {
        log.warn({ server: row.name }, 'legacy MCP name cannot map onto the agent MCP layer — skipped')
        failed = true
        continue
      }
      // Already present (imported on an earlier boot, or the user configured
      // the same server by hand): the entry is covered, nothing to write.
      if (taken.has(name)) continue
      try {
        await svc.add(name, legacyEntryOf({ ...row, name }))
        taken.add(name)
        imported++
      } catch (e) {
        failed = true
        log.warn({ server: row.name, err: errorMessage(e) }, 'legacy MCP server import failed')
      }
    }
    if (!failed) {
      retireLegacyFile(file)
      // The retired seed field leaves config.json on its next write.
      try {
        writeConfig(loadConfig())
      } catch (e) {
        log.warn({ err: errorMessage(e) }, 'config.json mcpServers cleanup failed')
      }
    }
    log.info({ imported, failed }, 'legacy MCP servers imported into the agent layer')
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'legacy MCP migration skipped')
  }
}

function retireLegacyFile(file: string): void {
  if (!existsSync(file)) return
  try {
    renameSync(file, `${file}.imported`)
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'legacy mcp.json could not be retired')
  }
}
