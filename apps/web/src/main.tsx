import * as React from 'react'
import * as ReactDOMClient from 'react-dom/client'
import * as ReactJSXRuntime from 'react/jsx-runtime'
import * as uiPrimitives from '@lucky/ui-primitives'
import * as uiComponents from '@lucky/ui-components'
import * as clientRuntime from '@lucky/client-runtime'
import * as contractsTypes from '@lucky/contracts/types.js'
import { installIconSprite } from '@lucky/ui-primitives/icon-sprite.js'
import { bootClientPlugins, clientWindows, setBuiltinPluginInfo } from '@lucky/client-runtime/plugins/host.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import './style.css'
import '@lucky/chat/generative-ui/gu.css'
import { BUILTIN_PLUGIN_INFO, BUILTIN_PLUGINS } from 'virtual:lucky-client-plugins'

// Only plugin-declared windows fall through to the standard chrome; the pet
// and every built-in window mount their own. Keep react-query and the frame
// out of the shared boot graph for them.
const StandardWindowFrame = React.lazy(() =>
  import('@lucky/ui-window/frame.js').then(m => ({ default: m.StandardWindowFrame })),
)

const { createRoot } = ReactDOMClient

// live2dcubismcore is imported (as a side-effect) inside renderer/live2d/stage.ts
// so non-pet windows (console, ask, flyout, bubbles) don't pay for
// the Cubism WASM on every window boot.

const params = new URLSearchParams(window.location.search)
const winName = params.get('window') ?? ''
// Stamp the html element so per-window CSS (pointer-events, user-select)
// can target this document. The pet window leaves it blank so the global
// passthrough `pointer-events: none` applies; secondary windows opt back in
// via html[data-window='<name>'] rules.
document.documentElement.dataset.window = winName
// Apply the dsh theme mode (light/dark) first — ensures the correct token
// cascade is active before any component paints. The theme plugin adopts the
// same runtime once the kernel boots.
applyDshTheme()
// dsh's product icons reference `<symbol>` ids in a document sprite; mount it
// before any window renders so icons never paint empty while a lazy component
// has yet to load.
installIconSprite()
// Connect the dsh theme token bridge — receives community theme plugin
// overrides from the agents window and applies them locally.
connectDshThemeBridge()

// The frozen module table a plugin bundle's `require` resolves against.
const pluginModules = {
  'react': React,
  'react/jsx-runtime': ReactJSXRuntime,
  'react-dom/client': ReactDOMClient,
  '@lucky/ui-primitives': uiPrimitives,
  '@lucky/ui-components': uiComponents,
  '@lucky/client-runtime': clientRuntime,
  '@lucky/contracts/types.js': contractsTypes,
}

// Shell-owned windows render only what the shell feeds them; the pet (''),
// the console and every plugin-declared window boot installed bundles too.
const SHELL_WINDOWS = new Set(['agents', 'flyout', 'ask', 'approval', 'bubbles'])
setBuiltinPluginInfo(BUILTIN_PLUGIN_INFO)
// Each built-in plugin declares the window documents it can contribute to.
// Filtering the loaders here keeps the pet window from importing every
// settings page (and vice versa) just to have apply(ctx) return early.
const builtinForWindow = BUILTIN_PLUGINS
  .filter(row => row.windows.includes('*') || row.windows.includes(winName))
  .map(row => row.load())
const pluginBoot: Promise<unknown> = bootClientPlugins(pluginModules, winName, {
  plugins: builtinForWindow,
  thirdParty: !SHELL_WINDOWS.has(winName),
}).catch((e: unknown) => {
  console.error('[lucky] client plugin boot failed', e)
})

const target = document.getElementById('app')
if (!target) throw new Error('#app not found')

void pluginBoot.then(() => {
  // Built-in windows are mounted by their own Cordis plugin effect.
  if (target.dataset.mounted === '1') return
  const win = clientWindows.get(winName)
  if (!win) {
    // The pet is a transparent surface: a missing plugin leaves it empty
    // rather than painting an error over the desktop.
    if (winName === '') return
    createRoot(target).render(<div className="settings-panel-error">window plugin not found: {winName}</div>)
    return
  }
  createRoot(target).render(
    win.chrome === 'none'
      ? win.render(params)
      : (
        <React.Suspense fallback={null}>
          <StandardWindowFrame>{win.render(params)}</StandardWindowFrame>
        </React.Suspense>
      ),
  )
})
