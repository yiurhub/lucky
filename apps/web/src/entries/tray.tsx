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
import * as uiPrimitivesMenu from '@lucky/ui-primitives/menu.js'
import { pluginModules } from '@web/plugin-modules.js'
import { BUILTIN_PLUGINS } from 'virtual:lucky-client-plugins'

document.documentElement.dataset.window = 'tray'
// Paint the persisted theme before the plugin fibers settle; the theme plugin
// then owns the document listeners for the window's lifetime.
applyDshTheme()
connectDshThemeBridge()

const plugins = BUILTIN_PLUGINS.map(row => row.load())
// The shared menu UI library is part of the tray document's module table so
// installed plugin bundles render panel rows with the same components.
const trayModules = { ...pluginModules, '@lucky/ui-primitives/menu.js': uiPrimitivesMenu }

void bootClientPlugins(trayModules, 'tray', {
  plugins,
  thirdParty: true,
}).catch((error: unknown) => {
  console.error('[lucky] tray window plugin boot failed', error)
})
