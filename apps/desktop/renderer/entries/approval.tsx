// Dedicated entry for the approval popup window. Same rationale as the ask
// entry: skip the shared heavy entry and boot into a minimal chunk for
// instant first open. The diff preview (diff2html + jsdiff) is itself lazily
// loaded inside ApprovalWindow, so a no-diff approval loads even less.
import { createRoot } from 'react-dom/client'
import { applyActiveThemeCss, applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '../style.css'
import '../style-console.css'
import { ApprovalWindow } from '@renderer/pages/window/approval-window'

document.documentElement.dataset.window = 'approval'
// Apply dsh theme (light/dark mode and community plugin overrides)
applyDshTheme()
connectDshThemeBridge()
// Apply the active theme's CSS so the approval popup matches the picked theme.
applyActiveThemeCss()
window.addEventListener('storage', (e) => {
  // dsh theme key changed — re-apply the theme
  if (e.key === 'dsh:theme-mode') {
    applyDshTheme()
  }
})

const target = document.getElementById('app')
if (target) createRoot(target).render(<ApprovalWindow />)
