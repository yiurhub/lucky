import { createContext, useContext } from 'react'
import type { ChatState, ChatAction } from './chat-store'
import type { PersonasState, PersonasAction } from './personas-store'
import type { UIState, UIAction } from './ui-store'
import type { HealthSnapshot, HealthAction } from './health-store'

// One context per store slice. The provider memoizes each value on its own
// state, so a dispatch in one slice re-renders only that slice's consumers —
// the old single bundle context made the whole console tree re-render on any
// health poll / chat token.

export const ChatCtx = createContext<[ChatState, React.Dispatch<ChatAction>] | null>(null)
/** Dispatch-only slice: reading the actions must not subscribe the caller to
 *  the stream. The dispatch identity is stable, so this value never changes. */
export const ChatDispatchCtx = createContext<React.Dispatch<ChatAction> | null>(null)
export const PersonasCtx = createContext<[PersonasState, React.Dispatch<PersonasAction>] | null>(null)
export const UICtx = createContext<[UIState, React.Dispatch<UIAction>] | null>(null)
export const HealthCtx = createContext<[HealthSnapshot, React.Dispatch<HealthAction>] | null>(null)

function useSlice<T>(Ctx: React.Context<T | null>, name: string): T {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error(`use${name} must be used inside <StoresProvider>`)
  return ctx
}

export function useChat(): [ChatState, React.Dispatch<ChatAction>] {
  return useSlice(ChatCtx, 'Chat')
}
export function useChatDispatch(): React.Dispatch<ChatAction> {
  return useSlice(ChatDispatchCtx, 'ChatDispatch')
}
export function usePersonas(): [PersonasState, React.Dispatch<PersonasAction>] {
  return useSlice(PersonasCtx, 'Personas')
}
export function useUI(): [UIState, React.Dispatch<UIAction>] {
  return useSlice(UICtx, 'UI')
}
export function useHealth(): [HealthSnapshot, React.Dispatch<HealthAction>] {
  return useSlice(HealthCtx, 'Health')
}

export interface StoresContext {
  chat: [ChatState, React.Dispatch<ChatAction>]
  personas: [PersonasState, React.Dispatch<PersonasAction>]
  ui: [UIState, React.Dispatch<UIAction>]
  health: [HealthSnapshot, React.Dispatch<HealthAction>]
}

/** Legacy bundle hook — subscribes to all four slices. Prefer the per-slice
 *  hooks so an unrelated dispatch doesn't re-render the caller. */
export function useStores(): StoresContext {
  return { chat: useChat(), personas: usePersonas(), ui: useUI(), health: useHealth() }
}
