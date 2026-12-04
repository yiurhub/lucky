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
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Context, type Plugin, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentToolCatalogService, AgentToolRow } from '@lucky/agent-contract'
import { getLuckyDir } from '@lucky/home-paths'
import * as toolPersona from './persona.js'
import * as toolLive2d from './live2d.js'
import { enabledTools } from './tool-store.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tools'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const

/** Plugin configuration schema (no options — the children carry the rows). */
export const Config = z.object({})

const TOOLS_FILE = join(getLuckyDir(), 'tools.json')

/** `~/.lucky/tools.json` as the toggle path reads it: the enabled map plus any
 *  other top-level keys a hand edit added, which the rewrite carries over. */
interface ToolState {
  enabled: Record<string, boolean>
}

async function readState(): Promise<ToolState> {
  try {
    return JSON.parse(await readFile(TOOLS_FILE, 'utf-8')) as ToolState
  } catch {
    return { enabled: {} }
  }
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
 *  plugin's children); this service owns the declaration rows, the persisted
 *  switch and the re-sync a toggle triggers. */
export class ToolCatalog extends Service implements AgentToolCatalogService {
  private readonly groups: TrackedGroup[] = []
  private readonly listeners = new Set<(rows: AgentToolRow[]) => void>()
  /** Serialise writes so concurrent toggles don't interleave on the file
   *  (Windows file locking rejects overlapping writes). */
  private saveQueue: Promise<void> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'toolCatalog')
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

  async list(): Promise<AgentToolRow[]> {
    const enabled = await enabledTools()
    return this.groups.flatMap(g => g.rows.map(t => ({
      name: t.name,
      description: t.description,
      source: g.source,
      enabled: enabled[t.name] ?? true,
      toggleable: g.toggleable,
    })))
  }

  async setEnabled(name: string, enabled: boolean): Promise<void> {
    // The read-modify-write is one queued task, so two toggles fired together
    // both land instead of the second overwriting the first's snapshot.
    await this.save((state) => { state.enabled[name] = enabled })
    // The write settles before the registration re-sync — the sync reads the
    // store back, so a queued write would hand it the previous toggle.
    await this.sync()
    const rows = await this.list()
    for (const listener of this.listeners) {
      try {
        listener(rows)
      } catch (e) {
        this.ctx.logger.warn(`toolCatalog: watch listener failed: ${String(e)}`)
      }
    }
  }

  /** Re-sync every mounted set from the store; one set's failure is logged and
   *  never blocks the others or the toggle that triggered it. */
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

  private save(mutate: (state: ToolState) => void): Promise<void> {
    const next = this.saveQueue.then(async () => {
      const state = await readState()
      mutate(state)
      await mkdir(getLuckyDir(), { recursive: true })
      await writeFile(TOOLS_FILE, JSON.stringify(state, null, 2))
    })
    this.saveQueue = next.catch(() => undefined)
    return next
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
export function apply(ctx: Context): void {
  ctx.effect(() => {
    new ToolCatalog(ctx)
    return () => {}
  }, 'lucky-tools.catalog')
  for (const plugin of TOOL_PLUGINS) mount(ctx, plugin)
}
