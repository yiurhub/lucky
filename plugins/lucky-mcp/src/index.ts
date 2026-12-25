/**
 * dsh adapter for the engine-neutral MCP seam (`ctx.mcp`).
 *
 * dsh owns MCP: the web profile's `@deepseek-ai/dsh-mcp-manager` row mounts one
 * dsh-mcp-client per configured server, registers their tools on ctx.tools as
 * `mcp__<serverName>__<tool>`, persists entries through the settings service
 * (the profile patch), and runs OAuth through authorization/credentials. This
 * plugin publishes that fleet as `AgentMcpService` so lucky's console (and any
 * other agent adapter) talks to one shape instead of dsh internals.
 */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {
  AgentMcpAuthorization,
  AgentMcpEntry,
  AgentMcpServer,
  AgentMcpService,
} from '@lucky/agent-contract'
import { errorMessage } from '@lucky/util-core/errors.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-mcp'

/** Waits for the manager and the config services it reads and writes. */
export const inject = ['mcpManager', 'configEditor', 'settings'] as const

/** Plugin configuration schema (no options — the manager owns its config). */
export const Config = z.object({})

export interface ResolvedConfig extends Record<string, unknown> {}

interface DshStatus {
  state: string
  lastError?: string
  reason?: string
  result?: { cleanupError?: string }
  toolCount?: number
}

interface DshView {
  name: string
  configured: boolean
  status: DshStatus
  authorization?: { phase: string; authorizationUrl?: string; lastError?: string }
}

interface DshManager {
  list(): DshView[]
  restart(name: string): Promise<void>
  startAuthorization(name: string): Promise<{ phase: string; authorizationUrl?: string; lastError?: string }>
  config: { servers: { get(): Record<string, Record<string, unknown>> } }
}

interface DshSettings {
  mutate(namespace: string, operations: Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }>): Promise<void>
}

interface DshConfigEditor {
  configuration(): Array<{ entry: { options: { id: string; name: string } } }>
}

/** Map dsh's connection-status union onto the contract's stable words. */
function statusOf(view: DshView): Pick<AgentMcpServer, 'status' | 'lastError' | 'needsAuth' | 'toolCount'> {
  const s = view.status
  switch (s.state) {
    case 'connected':
      return { status: 'connected', toolCount: s.toolCount ?? 0 }
    case 'connecting':
      return { status: 'connecting', toolCount: 0 }
    case 'reconnecting':
      return { status: 'reconnecting', toolCount: 0, ...(s.lastError ? { lastError: s.lastError } : {}) }
    case 'waiting-authorization':
      return { status: 'error', toolCount: 0, needsAuth: true, ...(s.lastError ? { lastError: s.lastError } : {}) }
    case 'waiting-credentials':
      return { status: 'error', toolCount: 0, ...(s.lastError ? { lastError: s.lastError } : {}) }
    case 'disabled':
      return { status: 'disabled', toolCount: 0 }
    case 'failed': {
      const detail = s.lastError ?? (s.reason === 'cleanup' ? s.result?.cleanupError : undefined)
      return { status: 'error', toolCount: 0, ...(detail ? { lastError: detail } : {}) }
    }
    default:
      return { status: 'idle', toolCount: 0 }
  }
}

/** Non-empty string map, or undefined. */
function mapOf(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const src = value as Record<string, unknown>
  const out: Record<string, string> = {}
  let count = 0
  for (const key in src) {
    if (!Object.hasOwn(src, key)) continue
    const item = src[key]
    out[key] = typeof item === 'string' ? item : String(item)
    count++
  }
  return count > 0 ? out : undefined
}

/** Read one dsh server entry as the contract's entry shape. */
function entryOf(raw: Record<string, unknown> | undefined): AgentMcpEntry | undefined {
  if (!raw) return undefined
  const rawArgs = raw['args']
  let args: string[] | undefined
  if (Array.isArray(rawArgs) && rawArgs.length > 0) {
    args = []
    for (const item of rawArgs) args.push(String(item))
  }
  const env = mapOf(raw['env'])
  const headers = mapOf(raw['headers'])
  return {
    transport: raw['transport'] === 'streamable-http' ? 'streamable-http' : 'stdio',
    ...(typeof raw['command'] === 'string' && raw['command'] ? { command: raw['command'] } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(env ? { env } : {}),
    ...(typeof raw['cwd'] === 'string' && raw['cwd'] ? { cwd: raw['cwd'] } : {}),
    ...(typeof raw['url'] === 'string' && raw['url'] ? { url: raw['url'] } : {}),
    ...(headers ? { headers } : {}),
    ...(raw['enabled'] === false ? { enabled: false } : {}),
    ...(raw['oauth'] !== undefined ? { oauth: raw['oauth'] as Record<string, unknown> } : {}),
  }
}

class DshMcp extends Service implements AgentMcpService {
  /** Enabled flips awaiting the engine's settings write, so list() reports the
   *  switch immediately instead of waiting seconds for the settings reconcile. */
  private readonly pendingEnabled = new Map<string, boolean>()

  constructor(ctx: Context) {
    super(ctx, 'mcp')
  }

  private manager(): DshManager {
    return this.ctx.get('mcpManager') as DshManager
  }

  private settings(): DshSettings {
    return this.ctx.get('settings') as DshSettings
  }

  /** The profile entry id that owns the manager row — its settings namespace. */
  private namespace(): string {
    const editor = this.ctx.get('configEditor') as DshConfigEditor
    const row = editor.configuration().find(({ entry }) => entry.options.name === '@deepseek-ai/dsh-mcp-manager')
    if (!row) throw new Error('agent MCP manager row is missing from the profile')
    return row.entry.options.id
  }

  /** The dsh-shaped value of one entry; OAuth gets the stable credential key
   *  dsh requires, inherited across a rename so the saved grant survives. */
  private dshEntry(entry: AgentMcpEntry, serverName: string, previous?: AgentMcpEntry): Record<string, unknown> {
    const credentialKey = (entry.oauth?.['credentialKey'] as string | undefined) ??
      (previous?.oauth?.['credentialKey'] as string | undefined) ?? `mcp-client/${serverName}`
    return {
      transport: entry.transport,
      command: entry.command ?? '',
      args: entry.args ?? [],
      env: entry.env ?? {},
      cwd: entry.cwd ?? '',
      url: entry.url ?? '',
      headers: entry.headers ?? {},
      enabled: entry.enabled !== false,
      ...(entry.oauth !== undefined ? { oauth: { credentialKey } } : {}),
    }
  }

  private async write(serverName: string, entry: AgentMcpEntry, previousName?: string): Promise<void> {
    const previous = this.manager().config.servers.get()[previousName ?? serverName]
    const value = this.dshEntry(entry, serverName, entryOf(previous))
    await this.settings().mutate(this.namespace(), [
      { op: 'set', path: ['servers', serverName], value },
    ])
    if (previousName !== undefined && previousName !== serverName) {
      await this.settings().mutate(this.namespace(), [
        { op: 'unset', path: ['servers', previousName] },
      ])
    }
  }

  list(): Promise<AgentMcpServer[]> {
    const manager = this.manager()
    const entries = manager.config.servers.get()
    const views = new Map<string, DshView>()
    for (const view of manager.list()) views.set(view.name, view)
    const pendingEnabled = this.pendingEnabled
    const rows: AgentMcpServer[] = []
    for (const serverName of Object.keys(entries)) {
      const view = views.get(serverName)
      const entry = entryOf(entries[serverName])
      const pending = pendingEnabled.get(serverName)
      rows.push({
        name: serverName,
        entry: entry
          ? { ...entry, ...(pending === undefined ? {} : { enabled: pending }) }
          : undefined,
        ...(view ? statusOf(view) : { status: 'idle', toolCount: 0 }),
        ...(view?.authorization ? { authorization: view.authorization } : {}),
      })
    }
    // Servers an installed plugin registered: the manager lists them but no
    // config entry owns them.
    for (const view of views.values()) {
      if (Object.hasOwn(entries, view.name)) continue
      rows.push({
        name: view.name,
        ...statusOf(view),
        ...(view.authorization ? { authorization: view.authorization } : {}),
      })
    }
    return Promise.resolve(rows)
  }

  async add(serverName: string, entry: AgentMcpEntry): Promise<void> {
    if (Object.hasOwn(this.manager().config.servers.get(), serverName)) {
      throw new Error(`MCP server "${serverName}" already exists`)
    }
    await this.write(serverName, entry)
  }

  async update(serverName: string, entry: AgentMcpEntry, previousName?: string): Promise<void> {
    if (!Object.hasOwn(this.manager().config.servers.get(), previousName ?? serverName)) {
      throw new Error(`MCP server "${previousName ?? serverName}" not found`)
    }
    await this.write(serverName, entry, previousName)
  }

  async remove(serverName: string): Promise<void> {
    if (!Object.hasOwn(this.manager().config.servers.get(), serverName)) {
      throw new Error(`MCP server "${serverName}" not found`)
    }
    await this.settings().mutate(this.namespace(), [
      { op: 'unset', path: ['servers', serverName] },
    ])
  }

  /** Optimistic: reports the flip at once and writes the engine's settings in
   *  the background; the manager reconciles the live client from that write. */
  setEnabled(serverName: string, enabled: boolean): Promise<void> {
    if (!Object.hasOwn(this.manager().config.servers.get(), serverName)) {
      throw new Error(`MCP server "${serverName}" not found`)
    }
    const ns = this.namespace()
    this.pendingEnabled.set(serverName, enabled)
    void this.settings().mutate(ns, [
      { op: 'set', path: ['servers', serverName, 'enabled'], value: enabled },
    ]).catch((e: unknown) => {
      this.ctx.logger.warn(`lucky-mcp: enable write failed: ${errorMessage(e)}`)
    }).finally(() => {
      if (this.pendingEnabled.get(serverName) === enabled) this.pendingEnabled.delete(serverName)
    })
    return Promise.resolve()
  }

  async restart(serverName?: string): Promise<void> {
    const manager = this.manager()
    if (serverName !== undefined) {
      await manager.restart(serverName)
      return
    }
    await Promise.allSettled(Object.keys(manager.config.servers.get()).map(n => manager.restart(n)))
  }

  async authorize(serverName: string): Promise<AgentMcpAuthorization> {
    return this.manager().startAuthorization(serverName)
  }

  /** Subscribe to the manager's own status event; every flip re-reads the
   *  list, so the listener receives the engine's live view. */
  watch(listener: (servers: AgentMcpServer[]) => void): () => void {
    const events = this.ctx as unknown as {
      on(event: string, callback: (name: string, status: unknown) => void): () => void
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = events.on('mcp-manager/status', () => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        void this.list().then(listener).catch((e: unknown) => {
          this.ctx.logger.warn(`lucky-mcp: watch list failed: ${errorMessage(e)}`)
        })
      }, 120)
      timer.unref()
    })
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      stop()
    }
  }
}

/**
 * Plugin apply function — publishes the dsh-backed MCP service on the tree.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new DshMcp(ctx)
    return () => {}
  }, 'lucky-mcp.apply()')
}
