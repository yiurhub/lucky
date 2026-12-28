import { memo, useEffect, useRef } from 'react'
import { useChatSelector, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { animateIn } from '@lucky/client-runtime/utils/animations/index.js'
import { petActions, type PetActionContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

/**
 * Right-click action toolbar. It owns no menu functions: every row is a
 * `ctx.petActions` contribution from its own Cordis plugin, and the panel
 * only resolves order/label/icon/visibility against the live store snapshot.
 */
function ActionPanelInner(): React.JSX.Element | null {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const actions = useRegistry(petActions)
  const panelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!uiState.showMenu) return
    // Open: fade + slide-up via animejs. Fall back to CSS keyframe if the
    // user has prefers-reduced-motion on (animateIn is a no-op then).
    animateIn(panelRef.current, { fromY: 6, durationMs: 180 })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dispatchUI({ type: 'set-show-menu', show: false, pos: null })
    }
    const onClick = (e: MouseEvent): void => {
      if (panelRef.current && panelRef.current.contains(e.target as Node)) return
      dispatchUI({ type: 'set-show-menu', show: false, pos: null })
    }
    window.addEventListener('keydown', onKey)
    const t = setTimeout(() => { window.addEventListener('mousedown', onClick) }, 0)
    return () => {
      window.removeEventListener('keydown', onKey)
      clearTimeout(t)
      window.removeEventListener('mousedown', onClick)
    }
  }, [uiState.showMenu, dispatchUI])

  if (!uiState.showMenu) return null

  function close(): void {
    dispatchUI({ type: 'set-show-menu', show: false, pos: null })
  }

  const context: PetActionContext = {
    alwaysOnTop: uiState.settings?.alwaysOnTop ?? true,
    personaId: personasState.current?.id ?? null,
    personaName: personasState.current?.name ?? null,
    ttsEnabled,
  }

  return (
    <div
      ref={panelRef}
      className="action-panel"
      role="menu"
      onClick={(e) => { e.stopPropagation() }}
      onKeyDown={(e) => {
        const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('.action-icon') ?? [])
        if (items.length === 0) return
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        let next = -1
        if (e.key === 'ArrowDown') next = (index + 1) % items.length
        else if (e.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
        else if (e.key === 'Home') next = 0
        else if (e.key === 'End') next = items.length - 1
        if (next < 0) return
        e.preventDefault()
        e.stopPropagation()
        items[next]?.focus()
      }}
    >
      {actions
        .filter(entry => entry.value.visible?.(context) !== false)
        .map((entry) => {
          const action = entry.value
          const label = typeof action.label === 'function' ? action.label(context) : action.label
          const icon = typeof action.icon === 'function' ? action.icon(context) : action.icon
          return (
            <div key={entry.id} className="action-slot">
              <button
                type="button"
                role="menuitem"
                className="action-icon"
                title={label}
                aria-label={label}
                onClick={() => {
                  void Promise.resolve(action.run(context)).finally(() => {
                    if (action.keepOpen !== true) close()
                  })
                }}
              >
                <Icon name={icon as IconName} />
              </button>
              <span className="action-label" aria-hidden="true">
                {label}
              </span>
            </div>
          )
        })}
    </div>
  )
}

export const ActionPanel = memo(ActionPanelInner, () => true)
