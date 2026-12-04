/** The lucky global token layer.
 *
 *  Every window paints from the `--lucky-*` vocabulary; the compiled default
 *  sheet (`luckyTokenSheets`) aliases it onto dsh's design system, so a dsh
 *  theme's inline overrides reach Lucky components without an edit.
 *
 *  A client plugin or another agent integration layers token values over that
 *  default with dsh's own `overrideTokens` vocabulary: a source id and a
 *  `ThemeTokenOverrides` map (`--token` → `{ light, dark }`). The layer's CSS is
 *  appended after the built-in sheet and wins by order; removing the layer
 *  restores the dsh default. Layers stack in registration order, later wins.
 */

export type ResolvedThemeMode = 'light' | 'dark'

/** One token's per-mode values — the `ThemeTokenModes` shape dsh's
 *  `ThemeTokenOverrides` declares (both modes mandatory). Restated here
 *  because importing that type pulls dsh's `ctx.theme: ThemeRuntime` merge
 *  into Lucky's Cordis program, which already declares its own `ctx.theme`. */
export interface ThemeTokenModes {
  light: string
  dark: string
}

export type ThemeTokenLayer = Record<string, ThemeTokenModes>

const layers = new Map<string, { seq: number; tokens: ThemeTokenLayer }>()
let seq = 0
let lastMode: ResolvedThemeMode = 'light'
let style: HTMLStyleElement | null = null

function render(): void {
  if (typeof document === 'undefined') return
  const rows: string[] = []
  for (const layer of [...layers.values()].sort((a, b) => a.seq - b.seq)) {
    for (const [token, modes] of Object.entries(layer.tokens)) rows.push(`  ${token}: ${modes[lastMode]};`)
  }
  if (rows.length === 0) {
    style?.remove()
    style = null
    return
  }
  style ??= document.createElement('style')
  style.id = 'lucky-theme-tokens'
  style.textContent = `/* lucky theme token layers */\nbody {\n${rows.join('\n')}\n}\n`
  if (!style.isConnected) document.head.appendChild(style)
}

/**
 * Stack one token layer over the default dsh values — dsh's own
 * `ThemeRuntime.overrideTokens` shape, so a plugin/agent reuses the same map
 * semantics. Both palette modes are required per token; the active mode picks.
 * @param source - stable layer id; re-registering replaces that layer.
 * @param tokens - token name → `{ light, dark }` CSS values.
 * @returns a disposer; removing the layer restores the previous value.
 */
export function overrideThemeTokens(source: string, tokens: ThemeTokenLayer): () => void {
  const layer = { seq: seq++, tokens }
  layers.set(source, layer)
  render()
  return () => {
    if (layers.get(source) !== layer) return
    layers.delete(source)
    render()
  }
}

/**
 * Apply every layer for one resolved mode. Called by the theme runtime on
 * every publish; the layers swap their light/dark values with the mode.
 * @param mode - the document's resolved palette.
 */
export function applyThemeTokenLayers(mode: ResolvedThemeMode): void {
  lastMode = mode
  render()
}
