/** Mount a window document inside the window plugin's Cordis effect. The
 *  plugin owns the React root's lifetime; main.tsx no longer renders
 *  built-in windows. */
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { StandardWindowFrame } from './frame.js'

export function mountWindow(render: () => ReactNode, framed = false): () => void {
  const target = document.getElementById('app')
  if (!target) throw new Error('#app not found')
  target.dataset.mounted = '1'
  const root = createRoot(target)
  root.render(framed ? <StandardWindowFrame>{render()}</StandardWindowFrame> : <>{render()}</>)
  return () => {
    delete target.dataset.mounted
    root.unmount()
  }
}
