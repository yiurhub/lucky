import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { bootClientPlugins, clientWindows, setBuiltinPluginInfo } from '@lucky/client-runtime/plugins/host.js'
import { resolveWindowTitle } from '@lucky/ui-window/window-title.js'
import { subscribeLocale } from '@lucky/client-runtime/i18n.js'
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

// The Cubism 4 core script is injected by the pet window's stage on demand,
// so non-pet windows (console, ask, flyout, bubbles) never load it.

const params = new URLSearchParams(window.location.search)
const winName = params.get('window') ?? ''
// Each window documents its own title: the shell passes it in ?title=, and a
// browser tab without one falls back to the localized window name.
const applyWindowTitle = (): void => {
  document.title = resolveWindowTitle(window.location.search, winName)
}
applyWindowTitle()
subscribeLocale(applyWindowTitle)
// Stamp the html element so per-window CSS (pointer-events, user-select)
// can target this document. The pet window leaves it blank so the global
// passthrough `pointer-events: none` applies; secondary windows opt back in
// via html[data-window='<name>'] rules.
document.documentElement.dataset.window = winName
// Apply the dsh theme mode (light/dark) first — ensures the correct token
// cascade is active before any component paints. The theme plugin adopts the
// same runtime once the kernel boots.
applyDshTheme()
// dsh's product icons reference `<symbol>` ids in a document sprite. The
// artwork table is ~90 KB of boot-path parse that the pet's first frame never
// uses, so mount it in the next task (menus still import it synchronously).
setTimeout(() => {
  void import('@lucky/ui-primitives/icon-sprite.js')
    .then((m) => { m.installIconSprite() })
    .catch(() => undefined)
}, 0)
// Connect the dsh theme token bridge — receives community theme plugin
// overrides from the agents window and applies them locally.
connectDshThemeBridge()

// Shell-owned windows render only what the shell feeds them; the pet (''),
// the console and every plugin-declared window boot installed bundles too.
const SHELL_WINDOWS = new Set(['agents', 'flyout', 'ask', 'approval', 'bubbles'])
setBuiltinPluginInfo(BUILTIN_PLUGIN_INFO)
// Each built-in plugin declares the window documents it can contribute to.
// Filtering the loaders here keeps the pet window from importing every
// settings page (and vice versa) just to have apply(ctx) return early.
const pluginsForWindow = BUILTIN_PLUGINS
  .filter(row => row.windows.includes('*') || row.windows.includes(winName))
const builtinForWindow = pluginsForWindow.map(row => row.load())
// A document a built-in plugin mounts (pet, console, tray, …) can paint before
// installed bundles arrive; only plugin-declared windows must wait for them.
const hasBuiltinWindow = pluginsForWindow.some(row => row.windows.includes(winName))
const pluginBoot: Promise<unknown> = bootClientPlugins(
  () => import('@web/plugin-modules.js').then(m => m.pluginModules),
  winName,
  {
    plugins: builtinForWindow,
    thirdParty: !SHELL_WINDOWS.has(winName),
    deferThirdParty: hasBuiltinWindow,
  },
).catch((e: unknown) => {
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
