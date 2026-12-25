/**
 * dsh adapter for the engine-neutral theme seam (`ctx.themeSync`).
 *
 * dsh's `ui-theme` setting is the durable theme preference; this plugin
 * publishes it as `AgentThemeService`, so the console's theme route reads and
 * writes one engine-neutral shape, and another engine adapter maps the same
 * contract onto whatever theme setting it owns. Lucky keeps no theme store of
 * its own — only the `theme:changed` bus event every window follows.
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentThemeMode, AgentThemeService } from '@lucky/agent-contract'
import { bus } from '@lucky/events'
import { readDshMode, watchDshTheme, writeDshMode } from '@lucky/dsh-core/theme-sync.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-theme'

/** The dsh settings service the theme row lives in. */
export const inject = ['settings'] as const

class DshTheme extends Service implements AgentThemeService {
  /** Last known mode, so reads never rebuild the full settings projection. */
  private current: AgentThemeMode | null | undefined
  /** Mode the settings row currently holds (undefined until first read). */
  private persisted: AgentThemeMode | null | undefined
  /** Latest mode waiting for the coalesced settings write. */
  private pending: AgentThemeMode | undefined
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private persisting = false

  constructor(ctx: Context) {
    super(ctx, 'themeSync')
    ctx.effect(() => () => {
      if (this.persistTimer !== undefined) {
        clearTimeout(this.persistTimer)
        this.persistTimer = undefined
      }
      this.drain()
    })
  }

  read(): Promise<AgentThemeMode | null> {
    if (this.current === undefined) this.adopt(readDshMode(this.ctx))
    return Promise.resolve(this.current ?? null)
  }

  /** The switch is announced on the bus by the route and applied locally by
   *  the window before this call; the settings row is written behind a short
   *  coalesced timer — dsh's settings write reconciles the profile and costs
   *  seconds, so it must never gate or repeat with every click. */
  write(mode: AgentThemeMode): Promise<boolean> {
    this.current = mode
    this.pending = mode
    if (this.persistTimer !== undefined) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      this.drain()
    }, 150)
    this.persistTimer.unref()
    return Promise.resolve(true)
  }

  watch(listener: (mode: AgentThemeMode) => void): () => void {
    return watchDshTheme(this.ctx, (mode) => {
      if (mode === this.current) {
        this.persisted = mode
        return
      }
      // External change (dsh's own settings UI): it wins over a queued write.
      this.pending = undefined
      if (this.persistTimer !== undefined) {
        clearTimeout(this.persistTimer)
        this.persistTimer = undefined
      }
      this.adopt(mode)
      listener(mode)
    })
  }

  private adopt(mode: AgentThemeMode | null): void {
    this.current = mode
    this.persisted = mode
  }

  private drain(): void {
    if (this.persisting) return
    const next = this.pending
    this.pending = undefined
    if (next === undefined) return
    if (this.persisted === undefined) this.persisted = readDshMode(this.ctx)
    if (next === this.persisted) return
    this.persisting = true
    void writeDshMode(this.ctx, next).then((ok) => {
      this.persisting = false
      if (ok) this.persisted = next
      if (this.pending !== undefined) this.drain()
    })
  }
}

/** Plugin apply function — publishes the dsh-backed theme seam and relays a
 *  dsh-side flip onto lucky's window bus. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const service = new DshTheme(ctx)
    // Installed at tree mount, not on the first theme route call: a change
    // made in dsh's own UI must reach every lucky window even if no window
    // has read the theme setting yet.
    return service.watch((mode) => {
      bus.emit('theme:changed', { mode })
    })
  }, 'lucky-theme.apply()')
}
