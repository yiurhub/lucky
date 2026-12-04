/**
 * dsh design-system theme runtime.
 *
 * One light/dark/system preference per document. The preference is persisted
 * in the key the boot scripts read, resolved through `prefers-color-scheme`,
 * and projected onto dsh's own document attributes (`body[data-ds-dark-theme]`,
 * `html[data-ds-theme-source]`), so the token sheets, the desktop's native
 * theme mirror, and every Lucky window agree without a second theme system.
 *
 * @module
 */

import { useSyncExternalStore } from 'react'
import { applyThemeTokenLayers } from './tokens.js'

export type ThemeMode = 'light' | 'dark' | 'system'

/** One resolved theme state, published on every change. */
export interface ThemeSnapshot {
  /** The persisted preference. */
  mode: ThemeMode
  /** The active palette (`system` resolved through the OS preference). */
  resolved: 'light' | 'dark'
  /** Monotonic change counter. */
  revision: number
}

// Shared across every Lucky window: main.tsx / entries/*.tsx listen for
// 'dsh:theme-mode' storage events to re-apply the theme in lockstep.
const THEME_KEY = 'dsh:theme-mode'

const listeners = new Set<() => void>()
let media: MediaQueryList | null = null
let mode: ThemeMode = readStoredMode()
let revision = 0
let snapshot: ThemeSnapshot = buildSnapshot()

function readStoredMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'dark' || v === 'light' || v === 'system') return v
  } catch {
    /* private mode */
  }
  return 'system'
}

function mediaDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  media ??= window.matchMedia('(prefers-color-scheme: dark)')
  return media.matches
}

function buildSnapshot(): ThemeSnapshot {
  const resolved = mode === 'system' ? (mediaDark() ? 'dark' : 'light') : mode
  return { mode, resolved, revision }
}

/** Write dsh's document contract. The theme-source attribute is what the
 *  desktop preload mirrors into Electron's `nativeTheme`. */
function applyThemeAttributes(): void {
  if (typeof document === 'undefined') return
  const dark = snapshot.resolved === 'dark'
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  document.documentElement.style.colorScheme = snapshot.resolved
  document.documentElement.setAttribute(
    'data-ds-theme-source',
    snapshot.mode === 'system' ? 'system' : snapshot.resolved,
  )
  // The lucky token layers follow the same resolved mode; without layers the
  // default dsh sheet stands.
  applyThemeTokenLayers(snapshot.resolved)
}

function publish(): void {
  revision += 1
  snapshot = buildSnapshot()
  applyThemeAttributes()
  for (const fn of [...listeners]) fn()
}

/** The current resolved theme state. */
export function getThemeSnapshot(): ThemeSnapshot {
  return snapshot
}

/** Subscribe to theme changes; returns the disposer. */
export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** The backend/dsh sync face, installed by the theme-sync plugin. */
export interface ThemeRemote {
  read(): Promise<ThemeMode | null>
  write(mode: ThemeMode): void
}

let remote: ThemeRemote | null = null

/** Install the backend sync face and adopt its current value. */
export function setThemeRemote(next: ThemeRemote | null): void {
  remote = next
  if (next === null) return
  void next.read()
    .then((nextMode) => {
      if (nextMode !== null) adoptRemoteMode(nextMode)
    })
    .catch(() => undefined)
}

/** Adopt a preference that came from dsh without echoing it back. */
export function adoptRemoteMode(next: ThemeMode): void {
  if (next === mode) return
  mode = next
  try {
    localStorage.setItem(THEME_KEY, next)
  } catch {
    /* private mode */
  }
  publish()
}

/** Switch the shared preference and persist it for the next boot. */
export function setThemeMode(next: ThemeMode): void {
  if (next === mode) return
  mode = next
  try {
    localStorage.setItem(THEME_KEY, next)
  } catch {
    /* private mode */
  }
  publish()
  remote?.write(next)
}

/** Start the OS-preference and cross-window storage listeners once per
 *  document; returns their disposer. */
export function initTheme(): () => void {
  if (typeof window === 'undefined') return () => undefined
  media ??= window.matchMedia('(prefers-color-scheme: dark)')
  applyThemeAttributes()
  const onMedia = (): void => {
    if (mode === 'system') publish()
  }
  media.addEventListener('change', onMedia)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== THEME_KEY) return
    const next = event.newValue
    if (next !== 'light' && next !== 'dark' && next !== 'system') return
    if (next === mode) return
    mode = next
    publish()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    media?.removeEventListener('change', onMedia)
    window.removeEventListener('storage', onStorage)
  }
}

/** Apply the stored preference to the document. Kept as the early boot call
 *  every window entry makes before its plugin kernel runs. */
export function applyDshTheme(): void {
  applyThemeAttributes()
}

/** Set the global theme mode. */
export const applyTheme = (next: ThemeMode): void => {
  setThemeMode(next)
}

/** Subscribe a component to the shared mode. */
export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribeTheme, () => snapshot.mode, () => snapshot.mode)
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
 * Legacy no-op kept only because the ask/approval entries still import
 * it; the dsh theme is applied entirely via dsh-theme.css +
 * applyDshTheme(). Delete once those entries drop the call.
 */
export const applyActiveThemeCss = (): void => {}

/** Optional theme hook — returns null when used outside a provider.
 * Shared components rendered in surfaces without a theme provider
 * (e.g., legacy settings UI, standalone approval window) use this
 * and fall back to a default theme instead of throwing. */
export interface ThemeValue {
  theme: ThemeMode
  setTheme: (t: ThemeMode) => void
}

export function useOptionalTheme(): ThemeValue {
  const theme = useThemeMode()
  return { theme, setTheme: setThemeMode }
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
