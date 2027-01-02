// Dedicated lightweight entry for the tray popup. Built-in plugin entries are
// thin and return unless they contribute to the tray document, so any client
// plugin can register tray rows while heavy panels stay lazy; installed
// bundles boot behind the first frame through the same shared window entry.
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import { bootWindowDocument } from '@lucky/ui-window/window-entry.js'
import { BUILTIN_PLUGINS, SHELL_WINDOWS } from 'virtual:lucky-client-plugins'

void bootWindowDocument({
  windowName: 'tray',
  builtinPlugins: BUILTIN_PLUGINS,
  shellWindows: SHELL_WINDOWS,
  moduleTable: async () => ({
    ...(await import('@web/plugin-modules.js')).pluginModules,
    '@lucky/ui-primitives/menu.js': await import('@lucky/ui-primitives/menu.js'),
  }),
}).ready
