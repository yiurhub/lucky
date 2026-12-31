/** Locale backend sync: the shared lucky/dsh preference. Reads the durable
 *  value on boot, writes the user's pick, and adopts a change made in dsh's
 *  agents window from the event stream. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/client-runtime/plugins/host.js'
import { adoptRemoteLocale, bindLocaleRemote, isLocaleId } from '@lucky/client-runtime/i18n.js'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/locale-sync'

export function apply(ctx: Context): void {
  ctx.effect(() => {
    bindLocaleRemote({
      async read() {
        const body = await invokeOrNull<{ locale?: unknown }>('locale.get')
        return isLocaleId(body?.locale) ? body.locale : null
      },
      write(locale) {
        void invokeEnvelope('locale.set', { locale })
      },
    })
    const off = connectEvents(
      (event, payload) => {
        if (event !== 'locale.changed') return
        const locale = (payload as { locale?: unknown } | null)?.locale
        if (isLocaleId(locale)) adoptRemoteLocale(locale)
      },
      () => undefined,
      undefined,
      { sessionFilter: false },
    )
    return () => {
      bindLocaleRemote(null)
      off()
    }
  }, 'locale: backend sync')
}
