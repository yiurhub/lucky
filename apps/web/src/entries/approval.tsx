// Dedicated entry for the approval popup: the shared window boot loads only
// the theme and approval window plugins, keeping the popup off the full console graph.
import '@lucky/ui-theme/dsh-theme.css'
import '@lucky/ui-theme/system.css'
import '@lucky/web/style.css'
import '@lucky/ui-window/style-console.css'
import { bootWindowDocument } from '@lucky/ui-window/window-entry.js'

void bootWindowDocument({
  windowName: 'approval',
  thirdParty: false,
  builtinPlugins: [
    { id: '@lucky/ui-theme', windows: ['*'], load: () => import('@lucky/ui-theme/client') },
    { id: '@lucky/ui-window-approval', windows: ['approval'], load: () => import('@lucky/ui-window-approval/client') },
  ],
}).ready
