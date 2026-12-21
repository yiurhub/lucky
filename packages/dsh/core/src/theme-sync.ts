/** dsh's `ui-theme` settings row as the engine-side mirror of lucky's theme
 *  preference. The durable file and the window bus are lucky's; this module
 *  only reads, writes and observes dsh's own setting, so the console's theme
 *  route never imports dsh. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { AgentThemeMode } from '@lucky/agent-contract'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('theme-sync')

/** dsh's theme plugin settings namespace (its config-form entry id). */
const THEME_NS = 'ui-theme'

export function isThemeMode(value: unknown): value is AgentThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function readDshMode(ctx: Context): AgentThemeMode | null {
  try {
    const form = ctx.settings.describe().find(row => row.ns === THEME_NS)
    const value = form?.value as { preference?: unknown } | undefined
    return isThemeMode(value?.preference) ? value.preference : null
  } catch {
    return null
  }
}

export async function writeDshMode(ctx: Context, mode: AgentThemeMode): Promise<boolean> {
  try {
    await ctx.settings.update(THEME_NS, { preference: mode })
    return true
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh theme write failed')
    return false
  }
}

/** Observe dsh-side theme changes; returns the disposer bound to this tree.
 *  Reads are deferred out of the settings describe pass that emits the event —
 *  describe projects every entry and a nested call would repeat that work — and
 *  coalesced so one write's burst of updates costs one read. */
export function watchDshTheme(ctx: Context, listener: (mode: AgentThemeMode) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const off = ctx.on('settings/document-updated', (ns: string) => {
    if (ns !== THEME_NS || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      const mode = readDshMode(ctx)
      if (mode !== null) listener(mode)
    }, 0)
    timer.unref()
  })
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    off()
  }
}
