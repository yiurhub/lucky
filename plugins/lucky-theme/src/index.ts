/**
 * dsh adapter for the engine-neutral theme mirror (`ctx.themeSync`).
 *
 * Lucky owns the durable theme preference and every window's mode. dsh's
 * agents window has its own `ui-theme` setting, so this plugin publishes that
 * row as `AgentThemeService`: the console's theme route reads and writes one
 * shape, and another engine adapter mirrors the same preference into whatever
 * theme setting it owns.
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentThemeMode, AgentThemeService } from '@lucky/agent-contract'
import { readDshMode, watchDshTheme, writeDshMode } from '@lucky/dsh-core/theme-sync.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-theme'

/** The dsh settings service the theme row lives in. */
export const inject = ['settings'] as const

class DshTheme extends Service implements AgentThemeService {
  constructor(ctx: Context) {
    super(ctx, 'themeSync')
  }

  read(): Promise<AgentThemeMode | null> {
    return Promise.resolve(readDshMode(this.ctx))
  }

  write(mode: AgentThemeMode): Promise<boolean> {
    return writeDshMode(this.ctx, mode)
  }

  watch(listener: (mode: AgentThemeMode) => void): () => void {
    return watchDshTheme(this.ctx, listener)
  }
}

/** Plugin apply function — publishes the dsh-backed theme mirror. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    new DshTheme(ctx)
    return () => {}
  }, 'lucky-theme.apply()')
}
