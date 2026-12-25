/** The window kernel's cordis context, stored by the boot so the lazy Remote
 *  client can install on it on first use without loading the dsh client
 *  stack in windows that never call a host method. */
import type { Context } from '@deepseek-ai/cordis'

let ctx: Context | null = null

export function setRemoteContext(context: Context): void {
  ctx = context
}

export function remoteContext(): Context | null {
  return ctx
}
