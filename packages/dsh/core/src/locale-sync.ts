/** dsh's `locale` settings row as the engine-side mirror of lucky's locale
 *  preference. This module only reads, writes and observes dsh's own setting,
 *  so the console's locale route never imports dsh. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('locale-sync')

/** dsh's locale plugin settings namespace (its config-form entry id). */
const LOCALE_NS = 'locale'

/** BCP 47-style language tag accepted by dsh's locale settings schema. */
const LOCALE_ID_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u

export function isLocaleTag(value: unknown): value is string {
  return typeof value === 'string' && LOCALE_ID_PATTERN.test(value)
}

export function readDshLocale(ctx: Context): string | null {
  try {
    const form = ctx.settings.describe().find(row => row.ns === LOCALE_NS)
    const value = form?.value as { preference?: unknown } | undefined
    return isLocaleTag(value?.preference) ? value.preference : null
  } catch {
    return null
  }
}

export async function writeDshLocale(ctx: Context, locale: string): Promise<boolean> {
  if (!isLocaleTag(locale)) return false
  try {
    await ctx.settings.update(LOCALE_NS, { preference: locale })
    return true
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh locale write failed')
    return false
  }
}

/** Observe dsh-side locale changes; returns the disposer bound to this tree.
 *  Reads are deferred out of the settings describe pass that emits the event —
 *  describe projects every entry and a nested call would repeat that work — and
 *  coalesced so one write's burst of updates costs one read. */
export function watchDshLocale(ctx: Context, listener: (locale: string) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const off = ctx.on('settings/document-updated', (ns: string) => {
    if (ns !== LOCALE_NS || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      const locale = readDshLocale(ctx)
      if (locale !== null) listener(locale)
    }, 0)
    timer.unref()
  })
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    off()
  }
}
