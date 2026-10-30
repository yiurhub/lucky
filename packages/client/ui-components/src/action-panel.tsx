import { memo, useEffect, useRef } from 'react'
import { getChatSnapshot } from '@lucky/client-runtime/stores/chat-selector.js'
import { activeStage } from '@lucky/live2d-stage/stage.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { animateIn } from '@lucky/client-runtime/utils/animations/index.js'
import { useChatSelector, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import { updateSettings } from '@lucky/client-runtime/stores/index.js'
import { openShellWindow, shell } from '@lucky/client-runtime/host.js'
import { petActions } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

interface Props {
  anchor: { x: number; y: number } | null
}

interface IconItem {
  kind: string
  icon: IconName
  title: string
  active?: boolean
  onClick: () => void
}

/**
 * Right-click action toolbar. Icons that own sub-options (character /
 * voice) open a FLYOUT WINDOW beside them — a separate OS window so
 * its content is never clipped. The rest (pin / settings / exit)
 * fire immediately.
 *
 * Render isolation: subscribes to ui + personas and a single chat flag —
 * never the chat context itself, whose value changes on every streamed
 * token. Anything else chat-shaped is read at event time via
 * getChatSnapshot(). memo()'d with an always-equal comparator because the
 * component ignores its props (anchor is decorative), so the streaming
 * parent's re-renders can't cascade in.
 */
function ActionPanelInner(_props: Props): React.JSX.Element | null {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const pluginActions = useRegistry(petActions)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const alwaysOnTop = uiState.settings?.alwaysOnTop ?? true

  useEffect(() => {
    if (!uiState.showMenu) return
    // Open: fade + slide-up via animejs. Fall back to CSS keyframe if
    // the user has prefers-reduced-motion on (animateIn is a no-op then).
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

  // Open a flyout window. Positioning is owned by the main process,
  // which centers every flyout on the live2d window — no icon/panel
  // geometry here, so personas / tts / models all land at the same spot.
  function openFlyout(kind: 'personas' | 'tts' | 'models', state?: unknown): void {
    if (shell === null) return
    void shell.flyout.open({ kind, state })
  }

  const items: IconItem[] = []
  const current = personasState.current
  // Always show the persona icon — even before useInit has loaded a
  // current persona, the flyout itself handles the "no personas" case.
  items.push({
    kind: 'persona',
    icon: 'persona',
    title: current?.name ?? '角色',
    onClick: () => {
      openFlyout('personas')
      close()
    },
  })
  items.push({
    kind: 'tts',
    icon: ttsEnabled ? 'voice-on' : 'voice-off',
    title: '语音',
    onClick: () => {
      // Event-time read — the flyout payload needs more chat fields than the
      // render does, and none of them justify a stream subscription.
      const chat = getChatSnapshot()
      openFlyout('tts', {
        ttsEnabled: chat.ttsEnabled,
        autoPlayTTS: chat.autoPlayTTS,
        voiceVolume: chat.ttsVolume,
        voiceSpeed: chat.ttsSpeed,
      })
      close()
    },
  })
  // Motion + expression picker — opens a flyout listing every motion
  // group + expression the loaded model actually exposes. Click an item
  // to fire it on the active stage.
  items.push({
    kind: 'models',
    icon: 'sparkles',
    title: '动作 / 表情',
    onClick: () => {
      openFlyout('models', {
        personaId: current?.id,
      })
      close()
    },
  })
  items.push({
    kind: 'top',
    icon: alwaysOnTop ? 'pin' : 'pin-off',
    title: '置顶',
    onClick: () => {
      void updateSettings({ alwaysOnTop: !alwaysOnTop })
    },
  })
  items.push({
    kind: 'console',
    icon: 'console',
    title: '控制台',
    onClick: () => {
      openShellWindow('console')
      close()
    },
  })
  // upstream standalone agents window — the full chat shell. Opened above
  // the console (fresh focus + z-order) from the pet's right-side panel.
  items.push({
    kind: 'agents',
    icon: 'nav-agents',
    title: '智能体',
    onClick: () => {
      openShellWindow('agents')
      close()
    },
  })
  // Live2D expression-stack controls — fire immediately, no flyout.
  // Rendered only when there's something to act on.
  if ((activeStage?.getExpressionHistoryDepth() ?? 0) > 0) {
    items.push({
      kind: 'expr-restore',
      icon: 'undo',
      title: '撤销上一个叠加',
      onClick: () => {
        activeStage?.restoreLastExpressionStack()
        close()
      },
    })
  }
  if ((activeStage?.getStackedExpressionCount() ?? 0) > 0) {
    items.push({
      kind: 'expr-reset',
      icon: 'reset',
      title: '重置叠加回默认',
      onClick: () => {
        activeStage?.resetExpressionStack()
        close()
      },
    })
  }
  items.push({
    kind: 'exit',
    icon: 'exit',
    title: '退出',
    onClick: () => {
      void shell?.window.close()
    },
  })

  for (const entry of pluginActions) {
    items.push({
      kind: `plugin:${entry.id}`,
      icon: entry.value.icon as IconName,
      title: entry.value.label,
      onClick: () => { entry.value.run() },
    })
  }

  return (
    <div ref={panelRef} className="action-panel" role="menu" onClick={(e) => { e.stopPropagation() }}>
      {items.map(it => (
        <div key={it.kind} className="action-slot">
          <button
            type="button"
            className={`action-icon${it.active ? ' active' : ''}`}
            title={it.title}
            aria-label={it.title}
            onClick={it.onClick}
          >
            <Icon name={it.icon} />
          </button>
          <span className="action-label" aria-hidden="true">
            {it.title}
          </span>
        </div>
      ))}
    </div>
  )
}

export const ActionPanel = memo(ActionPanelInner, () => true)
