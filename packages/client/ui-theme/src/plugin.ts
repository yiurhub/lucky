/** Browser theme plugin: provides `ctx.theme` over the document-wide runtime
 *  and owns its OS-preference / cross-window listeners for the plugin fiber's
 *  lifetime. The presenter is the runtime itself — no React path. */

import type { Context } from '@deepseek-ai/cordis'
import {
  getThemeSnapshot, initTheme, setThemeMode, subscribeTheme,
  type ThemeMode, type ThemeSnapshot,
} from './theme.js'
import { overrideThemeTokens, type ThemeTokenLayer } from './tokens.js'
import { installIconSprite } from '@lucky/ui-primitives/icon-sprite.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/ui-theme'

/** The service face consumers use; the runtime stays package-internal. */
export interface ThemeService {
  /** Current immutable snapshot. */
  get(): ThemeSnapshot
  /** Switch and persist the preference (`light` | `dark` | `system`). */
  set(mode: ThemeMode): void
  /** Subscribe to changes; returns the disposer. */
  subscribe(fn: () => void): () => void
  /** Stack token values over the default dsh sheet — dsh's own
   *  `ThemeRuntime.overrideTokens` shape (source id + `--token` → light/dark). */
  overrideTokens(source: string, tokens: ThemeTokenLayer): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    theme: ThemeService
  }
}

/**
 * Client plugin body: publish the theme service and start the document
 * listeners.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => initTheme(), 'theme: document listeners')
  ctx.effect(() => installIconSprite(), 'theme: icon sprite')
  ctx.effect(() => ctx.provide('theme', {
    get: getThemeSnapshot,
    set: setThemeMode,
    subscribe: subscribeTheme,
    overrideTokens: overrideThemeTokens,
  }), 'theme: service')
}
