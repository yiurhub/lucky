// Dedicated entry for the ask popup. It still loads only the ask window's
// CSS/theme, but the window itself is mounted by its Cordis plugin (the same
// plugin the main document uses), not by a direct React root here.
import { bootClientPlugins } from '@lucky/client-runtime/plugins/host.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import '@lucky/web/style.css'
import '@lucky/ui-window/style-console.css'
import { resolveWindowTitle } from '@lucky/ui-window/window-title.js'
document.title = resolveWindowTitle(window.location.search, 'ask')

document.documentElement.dataset.window = 'ask'
// Paint the persisted theme before the plugin fiber settles; the theme plugin
// then owns the document listeners for the window's lifetime.
applyDshTheme()
connectDshThemeBridge()

void bootClientPlugins({}, 'ask', {
  plugins: [
    import('@lucky/ui-theme/client'),
    import('@lucky/ui-window-ask/client'),
  ],
  thirdParty: false,
}).catch((error: unknown) => {
  console.error('[lucky] ask window plugin boot failed', error)
})
