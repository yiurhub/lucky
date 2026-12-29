// Dedicated lightweight entry for the tray popup. It boots the built-in
// client plugins that declare the `tray` document (window plugins registering
// tray rows + the theme kernel) plus installed bundles, against the shared
// module table, and skips the heavy shared index entry.
import { bootClientPlugins } from '@lucky/client-runtime/plugins/host.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import { pluginModules } from '@web/plugin-modules.js'
import { BUILTIN_PLUGINS } from 'virtual:lucky-client-plugins'

document.documentElement.dataset.window = 'tray'
// Paint the persisted theme before the plugin fibers settle; the theme plugin
// then owns the document listeners for the window's lifetime.
applyDshTheme()
connectDshThemeBridge()

const plugins = BUILTIN_PLUGINS
  .filter(row => row.windows.includes('tray') || row.windows.includes('*'))
  .map(row => row.load())

void bootClientPlugins(pluginModules, 'tray', {
  plugins,
  thirdParty: true,
}).catch((error: unknown) => {
  console.error('[lucky] tray window plugin boot failed', error)
})
