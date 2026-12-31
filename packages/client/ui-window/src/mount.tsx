/** Mount a window document inside the window plugin's Cordis effect. The
 *  plugin owns the React root's lifetime; main.tsx no longer renders
 *  built-in windows. */
import { Suspense, lazy, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'

// The standard frame drags the query cache and console chrome; only windows
// that mount framed (the console) fetch it — the pet and popups stay lean.
const StandardWindowFrame = lazy(() => import('./frame.js').then(m => ({ default: m.StandardWindowFrame })))

export function mountWindow(render: () => ReactNode, framed = false): () => void {
  const target = document.getElementById('app')
  if (!target) throw new Error('#app not found')
  target.dataset.mounted = '1'
  const root = createRoot(target)
  root.render(framed ? <Suspense fallback={null}><StandardWindowFrame>{render()}</StandardWindowFrame></Suspense> : <>{render()}</>)
  return () => {
    delete target.dataset.mounted
    root.unmount()
  }
}
