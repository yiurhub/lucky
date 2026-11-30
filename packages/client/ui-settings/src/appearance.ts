// Navigation layout prefs for the settings window - nav mode (side/top) and
// sidebar collapse state. Persisted to localStorage and shared across the
// window via useSyncExternalStore pub/sub so the Appearance panel and the
// shell stay in sync without a round-trip through the stores.

import { useSyncExternalStore } from 'react'

export type NavMode = 'side' | 'top'

const KEY_MODE = 'lucky:ui:nav-mode'
const KEY_COLLAPSED = 'lucky:ui:side-collapsed'
const KEY_MODE_SIDE_DEFAULT = 'lucky:ui:nav-mode-side-default'

const listeners = new Set<() => void>()
function emit(): void {
  listeners.forEach((l) => { l() })
}

try {
  // One-time move of the old top default to the new side default; an explicit
  // top choice made after this marker is kept.
  if (window.localStorage.getItem(KEY_MODE_SIDE_DEFAULT) !== '1') {
    window.localStorage.setItem(KEY_MODE_SIDE_DEFAULT, '1')
    if (window.localStorage.getItem(KEY_MODE) === 'top') window.localStorage.removeItem(KEY_MODE)
  }
} catch {
  /* private mode */
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}
function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* private mode */
  }
}

export function getNavMode(): NavMode {
  return read(KEY_MODE) === 'top' ? 'top' : 'side'
}
export function setNavMode(mode: NavMode): void {
  write(KEY_MODE, mode)
  emit()
}

export function getSideCollapsed(): boolean {
  return read(KEY_COLLAPSED) === '1'
}
export function setSideCollapsed(collapsed: boolean): void {
  write(KEY_COLLAPSED, collapsed ? '1' : '0')
  emit()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useAppearance(): {
  navMode: NavMode
  setNavMode: (m: NavMode) => void
  collapsed: boolean
  setCollapsed: (v: boolean) => void
} {
  const navMode = useSyncExternalStore(subscribe, getNavMode)
  const collapsed = useSyncExternalStore(subscribe, getSideCollapsed)
  return {
    navMode,
    setNavMode,
    collapsed,
    setCollapsed: setSideCollapsed,
  }
}
