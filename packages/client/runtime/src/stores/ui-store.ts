import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { Settings } from '@lucky/contracts/types.js'
import type { ToastMsg } from '@lucky/client-runtime/core/types.js'
import { useUI } from './context'

export interface UIState {
  settings: Settings | null
  showMenu: boolean
  menuPos: { x: number; y: number } | null
  toasts: ToastMsg[]
  /** Ids mid-exit-animation — kept mounted until the ToastItem's
   *  animateOut completes and dispatches dismiss-toast. */
  toastFading: Set<string>
  initError: string | null
}

export type UIAction =
  | { type: 'set-settings'; settings: Settings }
  | { type: 'set-show-menu'; show: boolean; pos: { x: number; y: number } | null }
  | { type: 'set-show-settings'; show: boolean }
  | {
    type: 'toast'
    id?: string
    text: string
    durationMs: number
    onRetry?: () => void
    progress?: number
    kind?: ToastMsg['kind']
    summary?: string
  }
  | { type: 'mark-toast-fading'; id: string }
  | { type: 'dismiss-toast'; id: string }
  | { type: 'set-init-error'; error: string | null }

export function uiReducer(state: UIState, action: UIAction): UIState {
  switch (action.type) {
    case 'set-settings':
      return { ...state, settings: action.settings }
    case 'set-show-menu':
      return { ...state, showMenu: action.show, menuPos: action.pos }
    case 'toast': {
      // Optional `id` patches an existing toast (in-place text/progress/
      // expiresAt update) instead of stacking. Used by the voice status
      // pipeline so a single card carries every downloading/extracting/
      // loading/ready phase without flooding the stack.
      const id = action.id ?? randomUUID()
      // 0 or negative = persistent until replaced/dismissed (the compaction
      // progress card); a finite expiry would start its fade on the next tick.
      const expiresAt = action.durationMs > 0 ? Date.now() + action.durationMs : Number.POSITIVE_INFINITY
      const next: ToastMsg = {
        id,
        text: action.text,
        expiresAt,
        ...(action.onRetry !== undefined ? { onRetry: action.onRetry } : {}),
        ...(action.progress !== undefined ? { progress: action.progress } : {}),
        ...(action.kind !== undefined ? { kind: action.kind } : {}),
        ...(action.summary !== undefined ? { summary: action.summary } : {}),
      }
      const idx = state.toasts.findIndex(t => t.id === id)
      const toasts = idx >= 0 ? state.toasts.map((t, i) => (i === idx ? next : t)) : [...state.toasts, next]
      return { ...state, toasts }
    }
    case 'mark-toast-fading': {
      if (state.toastFading.has(action.id)) return state
      const toastFading = new Set(state.toastFading)
      toastFading.add(action.id)
      return { ...state, toastFading }
    }
    case 'dismiss-toast': {
      const toastFading = new Set(state.toastFading)
      toastFading.delete(action.id)
      return { ...state, toastFading, toasts: state.toasts.filter(t => t.id !== action.id) }
    }
    case 'set-init-error':
      return { ...state, initError: action.error }
    default:
      return state
  }
}

export const initialUI: UIState = {
  settings: null,
  showMenu: false,
  menuPos: null,
  toasts: [],
  toastFading: new Set<string>(),
  initError: null,
}

/** Action bundle for the UI store. */
export function useUIActions() {
  const ui = useUI()
  return {
    setSettings: (patch: Partial<Settings>) => {
      const cur = ui[0].settings
      if (!cur) return
      ui[1]({ type: 'set-settings', settings: { ...cur, ...patch } })
    },
    setShowMenu: (show: boolean, pos: { x: number; y: number } | null) => { ui[1]({ type: 'set-show-menu', show, pos }) },
    setShowSettings: (show: boolean) => { ui[1]({ type: 'set-show-settings', show }) },
    toast: (text: string, durationMs = 3000, onRetry?: () => void, kind?: ToastMsg['kind']) => {
      ui[1]({ type: 'toast', text, durationMs, onRetry, kind }) },
    setInitError: (e: string | null) => { ui[1]({ type: 'set-init-error', error: e }) },
  }
}
