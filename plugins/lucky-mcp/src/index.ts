import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Lucky-mcp plugin — owns the external-MCP pool on the dsh side. Lucky's MCP
 * config module (~/.lucky/mcp.json + config.json mcpServers) pushes one mount
 * spec per server through the `luckyMcp` service; this side mounts a Cordis
 * plugin row per server — an `@deepseek-ai/dsh-mcp-client` instance that owns
 * the connection, reconnect loop, tool registration and teardown for exactly
 * that server. Tools land on ctx.tools under the dsh-native
 * `mcp__<serverName>__<rawName>` names, so dsh loops consume them with no
 * mirror.
 *
 * The bridge stays one-way from lucky (which owns the config files) to dsh;
 * snapshot queries return the live per-server state for lucky's read model.
 * A static per-server package is this same shape promoted to a row in
 * cordis.patch.yml with a fixed config — the dynamic mount is what keeps
 * mcp.json edits live without a restart.
 */

import type { Context, Fiber } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Side-effect type import: declaration-merges `ctx.tools` onto Context.
import type {} from '@deepseek-ai/dsh-tools'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-mcp'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const

/** Plugin configuration schema (no options — lucky's push cadence drives it). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** One server's resolved connection config, translated by lucky's MCP module
 *  into the dsh mcp-client config shape (transport-discriminated). */
export interface MountSpec {
  /** Stable lucky-side key (route/status identity); the mcp.json entry id. */
  id: string
  /** mcp-client namespace `[A-Za-z0-9_-]{1,32}`, unique across live rows. */
  serverName: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
}

/** One server's last-known state for lucky's read model. */
export interface ServerState {
  id: string
  serverName: string
  transport: string
  status: 'connected' | 'error' | 'mounting'
  error?: string
  /** Filled by the snapshot read (never cached — see {@link LuckyMcp.snapshot}). */
  toolNames: string[]
}

/** Stable identity of a mount — the fields whose change forces a reconnect. */
function specKey(s: MountSpec): string {
  return JSON.stringify(
    s.transport === 'stdio' ? [s.serverName, s.command, s.args, s.env, s.cwd] : [s.serverName, s.url, s.headers],
  )
}

/** Translate one mount spec into the dsh mcp-client config. All fields are
 *  filled explicitly — a direct ctx.plugin bypasses the Schemastery Config
 *  defaults the loader would otherwise apply. */
function mcpClientConfig(spec: MountSpec): import('@deepseek-ai/dsh-mcp-client').Config {
  return spec.transport === 'stdio'
    ? {
      transport: 'stdio',
      serverName: spec.serverName,
      command: spec.command ?? '',
      args: spec.args ?? [],
      env: spec.env ?? {},
      cwd: spec.cwd ?? '',
      toolCallTimeoutMs: 60_000,
      closeTimeoutMs: 5_000,
      expandTemplates: false,
      failOnStartupError: false,
      // Eager registration is the contract lucky's catalog reads: every tool
      // lands on ctx.tools at connect instead of a per-agent loader row.
      toolLoading: 'eager',
      catalogDescriptionMaxLength: 160,
    }
    : {
      transport: 'streamable-http',
      serverName: spec.serverName,
      url: spec.url ?? '',
      headers: spec.headers ?? {},
      toolCallTimeoutMs: 60_000,
      closeTimeoutMs: 5_000,
      expandTemplates: false,
      failOnStartupError: false,
      toolLoading: 'eager',
      catalogDescriptionMaxLength: 160,
    }
}

/** Registry bridge service — the push/pull target lucky's MCP module
 *  resolves through `ctx.get("luckyMcp")`. */
class LuckyMcp extends Service {
  private readonly mounts = new Map<string, { spec: MountSpec; fiber?: Fiber }>()
  private readonly states = new Map<string, ServerState>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'luckyMcp')
  }

  /** Replace the mounted set with the given specs (diffed per server).
   *  Serialised through a chain so a later push never races an in-flight
   *  swap — mcp-client rejects a duplicate serverName at load, and dispose
   *  must fully unwind before the replacement row starts. Force restarts
   *  every row regardless of spec identity (route refresh / re-auth). */
  mount(specs: MountSpec[], force = false): void {
    this.chain = this.chain
      .then(() => this.reconcile(specs, force))
      .catch((e: unknown) => {
        this.ctx.logger.warn(`lucky-mcp: reconcile failed: ${String(e)}`)
      })
  }

  /** Resolves when every mount queued so far has settled (connected or failed). */
  waitIdle(): Promise<void> {
    return this.chain.then(() => undefined)
  }

  /** Snapshot of every mounted server's last-known state. Tool names are read
   *  live off ctx.tools — they are the registration's own truth and change on
   *  reconnect and on the server's tool-list notifications, so the snapshot
   *  never carries a cached count. A row with registered tools is connected
   *  regardless of what a previous attempt left on the state. */
  snapshot(): ServerState[] {
    return [...this.states.entries()].map(([id, s]) => {
      const toolNames = this.collect(s.serverName)
      return { ...s, id, toolNames, status: toolNames.length > 0 ? 'connected' : s.status }
    })
  }

  private async reconcile(specs: MountSpec[], force: boolean): Promise<void> {
    const byId = new Map(specs.map(s => [s.id, s]))
    for (const [id, mount] of this.mounts) {
      const next = byId.get(id)
      if (force || !next || specKey(next) !== specKey(mount.spec)) await this.stop(id)
    }
    for (const spec of specs) {
      const current = this.mounts.get(spec.id)
      const retry = current && this.states.get(spec.id)?.status === 'error'
      if (!force && !retry && current && specKey(spec) === specKey(current.spec)) continue
      await this.start(spec)
    }
  }

  private async stop(id: string): Promise<void> {
    const mount = this.mounts.get(id)
    this.mounts.delete(id)
    this.states.delete(id)
    await mount?.fiber?.dispose()
  }

  private async start(spec: MountSpec): Promise<void> {
    const state: ServerState = {
      id: spec.id,
      serverName: spec.serverName,
      transport: spec.transport,
      status: 'mounting',
      toolNames: [],
    }
    this.states.set(spec.id, state)
    const mount: { spec: MountSpec; fiber?: Fiber } = { spec }
    this.mounts.set(spec.id, mount)
    try {
      const mod = await import('@deepseek-ai/dsh-mcp-client')
      const fiber = this.ctx.plugin(
        { name: mod.name, apply: mod.apply, inject: mod.inject, Config: mod.Config },
        mcpClientConfig(spec),
      )
      mount.fiber = fiber
      // dsh's apply resolves after the connection AND the initial tool
      // discovery settle (`connection.ready`); a failed first attempt still
      // resolves under failOnStartupError:false, so the row reads connected
      // and lucky's own initialize probe is what trims it.
      await fiber.await()
      state.status = 'connected'
    } catch (e) {
      // A rejected row keeps its namespace reservation until disposed —
      // unwind it so a later retry can claim the name again.
      const failed = mount.fiber
      mount.fiber = undefined
      try {
        await failed?.dispose()
      } catch {
        /* already unwound */
      }
      state.status = 'error'
      state.error = errorMessage(e)
      this.ctx.logger.warn(`lucky-mcp(${spec.serverName}): ${state.error}`)
    }
  }

  /** Tool names registered by one server — the mcp__<serverName>__ namespace. */
  private collect(serverName: string): string[] {
    const prefix = `mcp__${serverName}__`
    try {
      return this.ctx.tools
        .getAll()
        .filter(s => s.name.startsWith(prefix))
        .map(s => s.name)
    } catch {
      // A root that reads the registry mid-call fails the listing, never the
      // mount: the panel shows no names, the tools still work.
      return []
    }
  }
}

/**
 * Plugin apply function — publishes the bridge service on the dsh tree.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckyMcp(ctx)
    // Service disposal unwinds the registry with the fiber.
    return () => {}
  }, 'lucky-mcp.apply()')
}
