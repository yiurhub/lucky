/**
 * Theme utilities — dsh design system integration.
 *
 * The dsh theme uses `body[data-ds-dark-theme]` as the dark-mode
 * selector (matching the official dsh web UI).  All tokens come
 * from @deepseek-ai/dsh-client-ui-theme via dsh-theme.css.
 *
 * Community theme plugin compatibility: token overrides from the
 * dsh host (agents window) are broadcast via IPC and applied as
 * inline style variables on `body` — see `applyDshTokenOverrides()`.
 *
 * @module
 */

export type ThemeMode = 'light' | 'dark' | 'system'

// Key shared across every Lucky window: main.tsx / entries/*.tsx listen
// for 'dsh:theme-mode' storage events to re-apply the theme in lockstep.
const THEME_KEY = 'dsh:theme-mode'

function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'dark' || v === 'light' || v === 'system') return v
  } catch {
    /* private mode */
  }
  return 'system'
}

function isDark(mode: ThemeMode): boolean {
  if (mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return mode === 'dark'
}

/**
 * Apply the dsh theme mode to the document.
 * Sets `body[data-ds-dark-theme]` for dark mode (dsh convention).
 */
export function applyDshTheme(): void {
  const mode = readMode()
  const dark = isDark(mode)
  if (dark) {
    document.body.setAttribute('data-ds-dark-theme', '')
  } else {
    document.body.removeAttribute('data-ds-dark-theme')
  }
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

/**
 * Apply dsh token overrides received from the host.
 * Community theme plugins override alias tokens on the dsh page's
 * `body`; we re-apply them inline on our own `body` so every
 * Lucky window follows the active dsh theme.
 *
 * The payload also carries the source page's resolved color scheme
 * (`data-ds-dark-theme`: '1' = dark) — the sampled values are the
 * product of that mode, so consumer windows flip their own dark
 * attribute in lockstep instead of staying on local light tokens
 * while painting dark values (the "console went black" bug).
 */
export function applyDshTokenOverrides(tokens: Record<string, string>): void {
  for (const [name, value] of Object.entries(tokens)) {
    if (name === 'data-ds-dark-theme') continue
    document.body.style.setProperty(name, value)
  }
  const dark = tokens['data-ds-dark-theme'] === '1'
  if (dark) document.body.setAttribute('data-ds-dark-theme', '')
  else document.body.removeAttribute('data-ds-dark-theme')
}

/**
 * Clear all dsh token overrides (e.g. when switching back to
 * the default theme).
 */
export function clearDshTokenOverrides(): void {
  const body = document.body
  // Only remove CSS custom properties we know are dsh tokens
  const toRemove: string[] = []
  for (let i = 0; i < body.style.length; i++) {
    const prop = body.style[i]
    if (prop.startsWith('--dsw-') || prop.startsWith('--dsh-') || prop.startsWith('--ds-')) {
      toRemove.push(prop)
    }
  }
  for (const prop of toRemove) {
    body.style.removeProperty(prop)
  }
}

/**
 * Set the global theme mode for the document.
 */
export const applyTheme = (mode: ThemeMode): void => {
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* ignore */
  }
  applyDshTheme()
}

/**
 * Legacy no-op kept only because the ask/approval entries still import
 * it; the dsh theme is applied entirely via dsh-theme.css +
 * applyDshTheme(). Delete once those entries drop the call.
 */
export const applyActiveThemeCss = (): void => {}

/**
 * Optional theme hook — returns null when used outside a provider.
 * Shared components rendered in surfaces without a theme provider
 * (e.g., legacy settings UI, standalone approval window) use this
 * and fall back to a default theme instead of throwing.
 */
export interface ThemeValue {
  theme: ThemeMode
  setTheme: (t: ThemeMode) => void
}

export function useOptionalLuckyTheme(): ThemeValue {
  const theme = readMode()
  const setTheme = (t: ThemeMode) => {
    applyTheme(t)
  }
  return { theme, setTheme }
}

// ── Community theme plugin bridge listener ───────────────────────────
//
// The main process samples dsh alias tokens from the agents window
// (where community theme plugins run) and broadcasts them on the
// `dsh:theme-tokens` IPC channel.  We apply them as inline CSS vars
// on `body`, which overrides the default token sheet.
//
// This is the mechanism that makes third-party dsh themes work in
// every Lucky window — not just the agents window.

let bridgeConnected = false

/**
 * Connect the dsh theme token bridge listener.
 * Safe to call multiple times — only connects once.
 */
export function connectDshThemeBridge(): void {
  if (bridgeConnected) return
  if (typeof window === 'undefined') return
  // This package's own program does not carry @lucky/contracts/env's global
  // augmentation, so the bridge is read through the shape it is.
  const bridge = (globalThis as { lucky?: { events?: { on?: (event: string, cb: (payload: unknown) => void) => void } } }).lucky
  if (!bridge?.events?.on) return

  bridgeConnected = true
  bridge.events.on('dsh:theme-tokens', (payload: unknown) => {
    const tokens = payload as Record<string, string> | undefined
    if (!tokens || typeof tokens !== 'object') return
    applyDshTokenOverrides(tokens)
  })
}
