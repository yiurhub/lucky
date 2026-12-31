/** The window title the shell passes in the document URL (`?title=`). Every
 *  standard window carries its declared preset/manifest title there; absent in
 *  a plain browser tab or a chrome-less document. */
import { t } from '@lucky/client-runtime/locales.js'

export function windowTitle(search: string): string | undefined {
  const title = new URLSearchParams(search).get('title')
  return title === null || title === '' ? undefined : title
}

/** The title a window's document should carry: the shell-provided title when
 *  present, otherwise the localized window name (pet, console, ask, approval,
 *  agents, tray). */
export function resolveWindowTitle(search: string, windowName: string): string {
  const provided = windowTitle(search)
  if (provided !== undefined) return provided
  switch (windowName) {
    case 'console': return t('window.console')
    case 'ask': return t('window.ask')
    case 'approval': return t('window.approval')
    case 'agents': return t('window.agents')
    case 'tray': return t('window.tray')
    case '': return t('window.pet')
    default: return windowName
  }
}
