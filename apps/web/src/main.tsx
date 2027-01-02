import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import './style.css'
import '@lucky/chat/generative-ui/gu.css'
import { bootWindowDocument } from '@lucky/ui-window/window-entry.js'
import { BUILTIN_PLUGIN_INFO, BUILTIN_PLUGINS, SHELL_WINDOWS } from 'virtual:lucky-client-plugins'

void bootWindowDocument({
  builtinPlugins: BUILTIN_PLUGINS,
  shellWindows: SHELL_WINDOWS,
  pluginInfo: BUILTIN_PLUGIN_INFO,
  moduleTable: () => import('@web/plugin-modules.js').then(module => module.pluginModules),
}).ready
