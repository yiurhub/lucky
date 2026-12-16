import { useEffect, useMemo, useReducer, type ReactNode } from 'react'
import { chatReducer, initialChat } from './chat-store'
import { personasReducer, initialPersonas } from './personas-store'
import { uiReducer, initialUI } from './ui-store'
import { healthReducer, initialHealth } from './health-store'
import { publishChatState } from './chat-selector'
import { ChatCtx, ChatDispatchCtx, PersonasCtx, UICtx, HealthCtx } from './context'

export function StoresProvider({ children }: { children: ReactNode }): ReactNode {
  const chat = useReducer(chatReducer, initialChat)
  const personas = useReducer(personasReducer, initialPersonas)
  const ui = useReducer(uiReducer, initialUI)
  const health = useReducer(healthReducer, initialHealth)

  // Feed the selector mirror after every commit — post-effect, so selector
  // subscribers re-render outside the provider's own render pass.
  useEffect(() => {
    publishChatState(chat[0])
  })

  // Auto-dismiss toasts — one timer per toast. On expiry we only mark the
  // toast fading; the ToastItem plays its exit animation and dispatches the
  // real dismiss-toast on completion. (Previous version computed the earliest
  // expiry but dispatched dismiss-toast with id='', which the reducer's filter
  // never matched, so toasts accumulated forever.)
  useEffect(() => {
    if (ui[0].toasts.length === 0) return
    const timers: Array<ReturnType<typeof setTimeout>> = []
    for (const t of ui[0].toasts) {
      if (!Number.isFinite(t.expiresAt)) continue
      const ms = Math.max(0, t.expiresAt - Date.now())
      timers.push(setTimeout(() => {
        ui[1]({ type: 'mark-toast-fading', id: t.id })
      }, ms))
    }
    return () => { timers.forEach(clearTimeout) }
  }, [ui[0].toasts])

  // Memoize each slice's context value on its own state — dispatch is stable,
  // so the tuple reference only changes when that slice's state changes.
  const chatValue = useMemo(() => chat, [chat[0]])
  const personasValue = useMemo(() => personas, [personas[0]])
  const uiValue = useMemo(() => ui, [ui[0]])
  const healthValue = useMemo(() => health, [health[0]])

  return (
    <HealthCtx.Provider value={healthValue}>
      <UICtx.Provider value={uiValue}>
        <PersonasCtx.Provider value={personasValue}>
          <ChatCtx.Provider value={chatValue}>
            <ChatDispatchCtx.Provider value={chat[1]}>{children}</ChatDispatchCtx.Provider>
          </ChatCtx.Provider>
        </PersonasCtx.Provider>
      </UICtx.Provider>
    </HealthCtx.Provider>
  )
}
