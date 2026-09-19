// Dedicated entry for the ask popup window. Boots straight into AskWindow
// with a minimal chunk — no shared dispatcher, no react-query, no Live2D
// cubism core, no other window's CSS — so the first open is instant instead
// of paying for the shared ~1.2 MB entry. The component is imported
// statically (no dynamic import()) so the chunk loading == ready to mount,
// with no serial gap between entry boot and first paint.
import { createRoot } from 'react-dom/client'
import { applyActiveThemeCss, applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import '@lucky/ui-theme/dsh-theme.css'
import '../style.css'
import '../style-console.css'
import { AskWindow } from '@renderer/pages/window/ask-window'

// Stamp data-window so html[data-window='ask'] CSS applies (the window-shell
// ask variant + the ask visual definition that lives in style-console.css).
document.documentElement.dataset.window = 'ask'
// Apply dsh theme (light/dark mode and community plugin overrides)
applyDshTheme()
connectDshThemeBridge()
// Apply the active theme's CSS (cardCss/css via the mirror) so the ask popup
// matches the picked theme.
applyActiveThemeCss()
window.addEventListener('storage', (e) => {
  // dsh theme key changed — re-apply the theme
  if (e.key === 'dsh:theme-mode') {
    applyDshTheme()
  }
})

const target = document.getElementById('app')
if (target) createRoot(target).render(<AskWindow />)
