// Hotkey string format & display.
//
// Storage: lowercase, "+"-separated, fixed modifier order
// (ctrl → meta → alt → shift), then the key last.
//
// Display: capitalize the key, show modifiers in platform-aware
// words (Mac calls Meta "Cmd" and Alt "Option"; everyone else uses
// "Meta" / "Alt"). Storage is unchanged either way.

import { t } from '@lucky/client-runtime/locales.js'

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

const MOD_ORDER: Array<'ctrl' | 'meta' | 'alt' | 'shift'> = ['ctrl', 'meta', 'alt', 'shift']

const MOD_LABEL: Record<'ctrl' | 'meta' | 'alt' | 'shift', [mac: string, other: string]> = {
  ctrl: ['Ctrl', 'Ctrl'],
  meta: ['Cmd', 'Meta'],
  alt: ['Option', 'Alt'],
  shift: ['Shift', 'Shift'],
}

export interface ParsedHotkey {
  ctrl: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  /** Lowercase key as reported by KeyboardEvent.key, normalised
   *  (digit/letter lowercased; " " stays as "space"; named keys
   *  passed through, e.g. "ArrowUp", "F1", "Enter"). */
  key: string
}

/** Parse a stored hotkey string into structured form. Returns
 *  `null` for empty / malformed input so the caller can show
 *  "unset" rather than crash. */
export function parseHotkey(stored: string): ParsedHotkey | null {
  if (!stored) return null
  const parts = stored
    .toLowerCase()
    .split('+')
    .map(p => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return null
  const key = parts[parts.length - 1]
  const mods = new Set(parts.slice(0, -1))
  return {
    ctrl: mods.has('ctrl'),
    meta: mods.has('meta'),
    alt: mods.has('alt'),
    shift: mods.has('shift'),
    key,
  }
}

/** Render a stored hotkey for display. The key is capitalised;
 *  modifiers appear in canonical order with platform-aware words. */
export function formatHotkey(stored: string): string {
  const parsed = parseHotkey(stored)
  if (!parsed) return t('hotkey.unset')
  const labels = IS_MAC ? 'mac' : 'other'
  const modList: Array<'ctrl' | 'meta' | 'alt' | 'shift'> = MOD_ORDER.filter(m => parsed[m])
  const modText = modList.map(m => MOD_LABEL[m][labels === 'mac' ? 0 : 1]).join('+')
  const keyText = parsed.key.charAt(0).toUpperCase() + parsed.key.slice(1)
  return modText ? `${modText}+${keyText}` : keyText
}

/** Structural type for the keyboard fields the hotkey helpers
 *  read. Lets the same code accept both DOM `KeyboardEvent` and
 *  React's synthetic `KeyboardEvent` (they don't share a base
 *  type but expose the same fields). */
export interface HotkeyEventFields {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Build a stored hotkey string from a KeyboardEvent. Skips
 *  pure-modifier events (caller should treat those as
 *  "still waiting for the actual key") by returning `null`. */
export function serializeFromEvent(e: HotkeyEventFields): string | null {
  const mods: Array<'ctrl' | 'meta' | 'alt' | 'shift'> = []
  if (e.ctrlKey) mods.push('ctrl')
  if (e.metaKey) mods.push('meta')
  if (e.altKey) mods.push('alt')
  if (e.shiftKey) mods.push('shift')
  // Reject pure modifier presses — the user hasn't picked a key yet.
  if (isModifierKey(e.key)) return null
  // Reject named "lock" keys and Tab; Space and Enter are allowed
  // because users do bind them.
  if (e.key === 'Tab' || e.key === 'CapsLock' || e.key === 'NumLock') return null
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  return [...mods, key].join('+')
}

/** A KeyboardEvent.key value that represents only a modifier
 *  (no base key pressed). Used by the capture UI to decide
 *  "wait, don't commit yet". */
export function isModifierKey(key: string): boolean {
  return key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta' || key === 'OS'
}

/** Live preview string while the user is holding modifiers during
 *  capture. Shows the current modifier prefix so the user sees
 *  "Ctrl+Shift" while they decide which key to press. Returns
 *  the rest-prompt when no modifiers are held yet. */
export function previewFromEvent(e: HotkeyEventFields): string {
  const mods: Array<'ctrl' | 'meta' | 'alt' | 'shift'> = []
  if (e.ctrlKey) mods.push('ctrl')
  if (e.metaKey) mods.push('meta')
  if (e.altKey) mods.push('alt')
  if (e.shiftKey) mods.push('shift')
  if (mods.length === 0) return t('hotkey.pressAnyKey')
  const labels = IS_MAC ? 'mac' : 'other'
  return mods
    .sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b))
    .map(m => MOD_LABEL[m][labels === 'mac' ? 0 : 1])
    .join('+')
}

/** Compare a KeyboardEvent against an already-parsed hotkey. The
 *  match is exact on the modifier set + key; an extra modifier
 *  on the event disqualifies it (e.g. `ctrl+1` doesn't match a
 *  `ctrl+shift+1` press). Split from `matchesHotkey` so keydown
 *  hot paths can parse once per config change instead of once
 *  per keystroke. */
export function matchesParsedHotkey(parsed: ParsedHotkey, e: HotkeyEventFields): boolean {
  if (e.ctrlKey !== parsed.ctrl) return false
  if (e.metaKey !== parsed.meta) return false
  if (e.altKey !== parsed.alt) return false
  if (e.shiftKey !== parsed.shift) return false
  const eventKey = e.key.length === 1 ? e.key.toLowerCase() : e.key
  return eventKey === parsed.key
}

/** Compare a KeyboardEvent against a stored hotkey string.
 *  Convenience wrapper over `parseHotkey` + `matchesParsedHotkey`. */
export function matchesHotkey(stored: string, e: HotkeyEventFields): boolean {
  const parsed = parseHotkey(stored)
  return parsed ? matchesParsedHotkey(parsed, e) : false
}
