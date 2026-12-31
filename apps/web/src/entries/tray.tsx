// Dedicated lightweight entry for the tray popup. It boots the theme kernel,
// the tray window plugin, and every built-in client plugin (their entries are
// thin and return unless they contribute to the tray document — so ANY client
// plugin, not just window plugins, can register tray menu items), plus
// installed plugin bundles. Only lightweight plugin entry chunks load; panels
// stay lazy.
import { bootClientPlugins } from '@lucky/client-runtime/plugins/host.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import { BUILTIN_PLUGINS } from 'virtual:lucky-client-plugins'
import { resolveWindowTitle } from '@lucky/ui-window/window-title.js'
document.title = resolveWindowTitle(window.location.search, 'tray')

document.documentElement.dataset.window = 'tray'
// Paint the persisted theme before the plugin fibers settle; the theme plugin
// then owns the document listeners for the window's lifetime.
applyDshTheme()
connectDshThemeBridge()

// Only the plugins that contribute to the tray document (language/theme sync,
// the window rows and the tray shell itself) — the other windows' entries
// return early anyway and only add chunk loads to the popup's boot.
const plugins = BUILTIN_PLUGINS
  .filter(row => row.windows.includes('*') || row.windows.includes('tray'))
  .map(row => row.load())

// The shared module table is resolved only when installed bundles exist; the
// menu UI library rides it so installed plugin panels render the same rows.
const trayModules = async () => ({
  ...(await import('@web/plugin-modules.js')).pluginModules,
  '@lucky/ui-primitives/menu.js': await import('@lucky/ui-primitives/menu.js'),
})

void bootClientPlugins(trayModules, 'tray', {
  plugins,
  thirdParty: true,
  deferThirdParty: true,
}).catch((error: unknown) => {
  console.error('[lucky] tray window plugin boot failed', error)
})
