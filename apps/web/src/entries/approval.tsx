// Dedicated entry for the approval popup. Same as ask: the window plugin owns
// the mount through Cordis; the entry only prepares theme/CSS.
import { bootClientPlugins } from '@lucky/client-runtime/plugins/host.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import '@lucky/web/style.css'
import '@lucky/ui-window/style-console.css'
import { resolveWindowTitle } from '@lucky/ui-window/window-title.js'
document.title = resolveWindowTitle(window.location.search, 'approval')

document.documentElement.dataset.window = 'approval'
applyDshTheme()
connectDshThemeBridge()

void bootClientPlugins({}, 'approval', {
  plugins: [
    import('@lucky/ui-theme/client'),
    import('@lucky/ui-window-approval/client'),
  ],
  thirdParty: false,
}).catch((error: unknown) => {
  console.error('[lucky] approval window plugin boot failed', error)
})
