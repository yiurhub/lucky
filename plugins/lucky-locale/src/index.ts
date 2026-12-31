/**
 * dsh adapter for the engine-neutral locale seam (`ctx.localeSync`).
 *
 * dsh's `locale` setting is the durable locale preference; this plugin
 * publishes it as `AgentLocaleService`, so the console's locale route reads
 * and writes one engine-neutral shape, and another engine adapter maps the
 * same contract onto whatever locale setting it owns. Lucky keeps no locale
 * store of its own — only the `locale:changed` bus event every window follows.
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentLocaleService } from '@lucky/agent-contract'
import { bus } from '@lucky/events'
import { readDshLocale, watchDshLocale, writeDshLocale } from '@lucky/dsh-core/locale-sync.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-locale'

/** The dsh settings service the locale row lives in. */
export const inject = ['settings'] as const

class DshLocale extends Service implements AgentLocaleService {
  /** Last known locale, so reads never rebuild the full settings projection. */
  private current: string | null | undefined
  /** Locale the settings row currently holds (undefined until first read). */
  private persisted: string | null | undefined
  /** Latest locale waiting for the coalesced settings write. */
  private pending: string | undefined
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private persisting = false

  constructor(ctx: Context) {
    super(ctx, 'localeSync')
    ctx.effect(() => () => {
      if (this.persistTimer !== undefined) {
        clearTimeout(this.persistTimer)
        this.persistTimer = undefined
      }
      this.drain()
    })
  }

  read(): Promise<string | null> {
    if (this.current === undefined) this.adopt(readDshLocale(this.ctx))
    return Promise.resolve(this.current ?? null)
  }

  /** The switch is announced on the bus by the route and applied locally by
   *  the window before this call; the settings row is written behind a short
   *  coalesced timer — dsh's settings write reconciles the profile and costs
   *  seconds, so it must never gate or repeat with every click. */
  write(locale: string): Promise<boolean> {
    this.current = locale
    this.pending = locale
    if (this.persistTimer !== undefined) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      this.drain()
    }, 150)
    this.persistTimer.unref()
    return Promise.resolve(true)
  }

  watch(listener: (locale: string) => void): () => void {
    return watchDshLocale(this.ctx, (locale) => {
      if (locale === this.current) {
        this.persisted = locale
        return
      }
      // External change (dsh's own settings UI): it wins over a queued write.
      this.pending = undefined
      if (this.persistTimer !== undefined) {
        clearTimeout(this.persistTimer)
        this.persistTimer = undefined
      }
      this.adopt(locale)
      listener(locale)
    })
  }

  private adopt(locale: string | null): void {
    this.current = locale
    this.persisted = locale
  }

  private drain(): void {
    if (this.persisting) return
    const next = this.pending
    this.pending = undefined
    if (next === undefined) return
    if (this.persisted === undefined) this.persisted = readDshLocale(this.ctx)
    if (next === this.persisted) return
    this.persisting = true
    void writeDshLocale(this.ctx, next).then((ok) => {
      this.persisting = false
      if (ok) this.persisted = next
      if (this.pending !== undefined) this.drain()
    })
  }
}

/** Plugin apply function — publishes the dsh-backed locale seam and relays a
 *  dsh-side switch onto lucky's window bus. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const service = new DshLocale(ctx)
    // Installed at tree mount, not on the first locale route call: a change
    // made in dsh's own UI must reach every lucky window even if no window
    // has read the locale setting yet.
    return service.watch((locale) => {
      bus.emit('locale:changed', { locale })
    })
  }, 'lucky-locale.apply()')
}
