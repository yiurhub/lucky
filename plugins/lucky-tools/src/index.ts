/**
 * Lucky-tools plugin — lucky's tool pool on dsh's own `ctx.tools` registry,
 * plus the console's view of that pool.
 *
 * The one registration point: every tool any tree declares is projected here
 * through the shared `mountToolSet` (`./dsh.js`), and each module below is one
 * dsh-shaped child fiber that owns its `ctx.tools` rows. The `toolCatalog`
 * service published here is the console side of the same pool — the rows the
 * tools route lists and toggles — following the MCP plugin's shape: dsh owns
 * the registry and execution, lucky owns the declarations, and the service is
 * only the seam between them.
 *
 * The console's switches are this row's own volatile profile setting
 * (`disabledTools`), persisted by dsh's settings service like any other
 * plugin configuration — lucky keeps no store file of its own.
 *
 * A new tool is a module beside the ones below — declaring which const it
 * projects and under which source — never a plugin of its own. The tool
 * itself stays in its owning package (`@lucky/persona`, `@lucky/live2d`), so
 * the backend and the renderer read the same declaration.
 *
 * Names already registered by a dsh-shipped tool (read/write/edit from
 * tool-fs, bash from tool-bash, …) are left alone by the children —
 * `ctx.tools.register` throws on duplicates within one layer, and the
 * dsh-native definition keeps the slot.
 */
import { type Context, type Plugin, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentToolCatalogService, AgentToolRow } from '@lucky/agent-contract'
import * as toolPersona from './persona.js'
import * as toolLive2d from './live2d.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools', 'settings', 'configEditor'] as const

/** Console tool switches, persisted in this row's profile settings. */
export interface Config {
  disabledTools: Volatile<string[]>
}

/** Plugin configuration schema — names in `disabledTools` read as off. */
export const Config = z.object({
  disabledTools: z.array(z.string()).default([]).volatile(),
})

export interface ResolvedConfig extends Record<string, unknown> {}

interface SettingsFace {
  update(ns: string, patch: object): Promise<void>
}

interface ConfigEditorFace {
  configuration(): Array<{ entry: { options: { id: string; name: string } } }>
}

/** One registered declaration set. `set` is the live `ctx.tools` projection a
 *  toggle must re-sync; absent for rows nothing gates (memory). */
interface TrackedGroup {
  source: string
  rows: Array<{ name: string; description: string }>
  toggleable: boolean
  set?: { sync(): Promise<void> }
}

/** The console's view of lucky's injected tool pool: the rows the tools route
 *  lists and toggles. The registration itself stays in `ctx.tools` (this
 *  plugin's children); this service owns the declaration rows, the profile
 *  switch and the re-sync a toggle triggers. */
export class ToolCatalog extends Service implements AgentToolCatalogService {
  private readonly groups: TrackedGroup[] = []
  private readonly listeners = new Set<(rows: AgentToolRow[]) => void>()
  /** Live switch set; the profile write follows debounced in the background. */
  private readonly disabledTools: Set<string>
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private persisting: Promise<void> = Promise.resolve()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'toolCatalog')
    this.disabledTools = new Set(config.disabledTools.get())
    ctx.effect(() => () => {
      if (this.persistTimer !== undefined) {
        clearTimeout(this.persistTimer)
        this.persistTimer = undefined
        this.queuePersist()
      }
    })
  }

  /** The current switch for one tool name. */
  isEnabled(name: string): boolean {
    return !this.disabledTools.has(name)
  }

  /** Register one module's declarations with the console catalog. Returns the
   *  disposer the caller's fiber runs on unload, so a reloaded module re-tracks
   *  instead of stacking a second copy of its rows. */
  track(
    source: string,
    rows: ReadonlyArray<{ name: string; description: string }>,
    options?: { toggleable?: boolean; set?: { sync(): Promise<void> } },
  ): () => void {
    const group: TrackedGroup = {
      source,
      rows: rows.map(t => ({ name: t.name, description: t.description })),
      toggleable: options?.toggleable ?? true,
      set: options?.set,
    }
    this.groups.push(group)
    return () => {
      const index = this.groups.indexOf(group)
      if (index !== -1) this.groups.splice(index, 1)
    }
  }

  list(): Promise<AgentToolRow[]> {
    return Promise.resolve(this.groups.flatMap(g => g.rows.map(t => ({
      name: t.name,
      description: t.description,
      source: g.source,
      enabled: !this.disabledTools.has(t.name),
      toggleable: g.toggleable,
    }))))
  }

  /** Flip the registration immediately; the profile write is coalesced in the
   *  background — the dsh settings reconcile takes seconds and must not gate
   *  the console. */
  async setEnabled(name: string, enabled: boolean): Promise<void> {
    if (this.settings() === undefined) throw new Error('tool toggles require the dsh settings service')
    if (enabled) this.disabledTools.delete(name)
    else this.disabledTools.add(name)
    await this.sync()
    const rows = await this.list()
    for (const listener of this.listeners) {
      try {
        listener(rows)
      } catch (e) {
        this.ctx.logger.warn(`toolCatalog: watch listener failed: ${String(e)}`)
      }
    }
    if (this.persistTimer !== undefined) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      this.queuePersist()
    }, 120)
    this.persistTimer.unref()
  }

  private settings(): SettingsFace | undefined {
    return this.ctx.get('settings')
  }

  private queuePersist(): void {
    const next = [...this.disabledTools]
    this.persisting = this.persisting.then(async () => {
      const settings = this.settings()
      const editor = this.ctx.get('configEditor') as ConfigEditorFace | undefined
      const row = editor?.configuration().find(({ entry }) => entry.options.name === '@lucky/dsh-tools')
      if (!settings || !row) return
      try {
        await settings.update(row.entry.options.id, { disabledTools: next })
      } catch (e) {
        this.ctx.logger.warn(`toolCatalog: persist failed: ${String(e)}`)
      }
    })
  }

  /** Re-sync every mounted set from the stored switches; one set's failure is
   *  logged and never blocks the others or the toggle that triggered it. */
  async sync(): Promise<void> {
    for (const group of this.groups) {
      try {
        await group.set?.sync()
      } catch (e) {
        this.ctx.logger.warn(`toolCatalog: registration sync failed: ${String(e)}`)
      }
    }
  }

  watch(listener: (rows: AgentToolRow[]) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** Every per-tool plugin this aggregate mounts (mount = register order). */
const TOOL_PLUGINS: Plugin[] = [toolPersona, toolLive2d]

/** Mount one child plugin; a failure is contained and logged, never fatal. */
function mount(ctx: Context, plugin: Plugin): void {
  Promise.resolve(ctx.plugin(plugin, {})).catch((error: unknown) => {
    ctx.logger.warn(`tool plugin mount failed: ${error instanceof Error ? error.message : String(error)}`)
  })
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Publishes the
 * console catalog, then mounts every per-tool plugin as a child fiber; each
 * child's disposal (this fiber's disposal) unregisters its tools.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => {
    new ToolCatalog(ctx, config)
    return () => {}
  }, 'lucky-tools.catalog')
  // The switch field is internal state, not a settings page.
  ctx.inject(['settings'], (scope: Context) => {
    const settings = scope.get('settings') as
      | { configure(presentation: { auto?: boolean }, owner?: unknown): () => void }
      | undefined
    scope.effect(() => settings ? settings.configure({ auto: false }, ctx.fiber) : () => {})
  })
  for (const plugin of TOOL_PLUGINS) mount(ctx, plugin)
}
