/** Built-in pet regions, contributed by their own Cordis plugin fibers into
 *  the slots the window root renders. */

import React from 'react'
import { Stage } from '@lucky/live2d-stage/stage-component.js'
import { Input } from '@lucky/chat/input.js'
import { ActionPanel } from '@lucky/ui-components/action-panel.js'
import { ToastItem } from '@lucky/ui-components/toast.js'
import { petSurfaces } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { shell } from '@lucky/client-runtime/host.js'
import { usePetView } from './pet-view.js'

export function StageSlot(): React.JSX.Element {
  const view = usePetView()
  if (view.persona !== null) {
    return (
      <Stage
        personaId={view.persona.id}
        persona={view.persona}
        onReady={view.onStageReady}
        onAnchor={view.onStageAnchor}
      />
    )
  }
  return (
    <div className="stage-placeholder">
      {view.initError !== null ? (
        <>
          <div style={{ fontWeight: 500 }}>初始化失败</div>
          <div style={{ maxWidth: 260, whiteSpace: 'pre-wrap' }}>{view.initError}</div>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
            Check ~/.lucky/characters/ and ~/.lucky/sessions/
          </div>
        </>
      ) : (
        <>
          <div className="compaction-progress-glyph">✶</div>
          <div>Loading persona…</div>
          <div style={{ fontSize: 10, opacity: 0.55, marginTop: 4 }}>
            lucky={shell === null ? 'none' : 'shell'} · list={view.personaCount}
          </div>
        </>
      )}
    </div>
  )
}

export function InputSlot(): React.JSX.Element {
  return <Input />
}

export function ActionsSlot(): React.JSX.Element {
  return <ActionPanel anchor={usePetView().anchor} />
}

export function ToastsSlot(): React.JSX.Element {
  const view = usePetView()
  return (
    <div className="toast-stack">
      {view.toasts.map(toast => (
        <ToastItem
          key={toast.id}
          toast={toast}
          fading={view.toastFading.has(toast.id)}
          onFadeOut={(id) => { view.dispatchUI({ type: 'mark-toast-fading', id }) }}
          onRemove={(id) => { view.dispatchUI({ type: 'dismiss-toast', id }) }}
        />
      ))}
    </div>
  )
}

function surfaces(overlay: boolean): React.JSX.Element {
  const rows = useRegistry(petSurfaces)
  return (
    <>
      {rows
        .filter(row => (row.value.slot === 'overlay') === overlay)
        .map(row => React.createElement(row.value.render, { key: row.id }))}
    </>
  )
}

export function SurfacesSlot(): React.JSX.Element {
  return surfaces(false)
}

export function OverlaySlot(): React.JSX.Element {
  return surfaces(true)
}
