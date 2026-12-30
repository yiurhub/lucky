/** The shared chrome an installed plugin's window body gets by default: the
 *  standard titlebar (carrying the window's own declared title) plus the same
 *  providers the console uses. A built-in window that draws its own document
 *  registers with `chrome: 'none'` instead. */

import type { ReactNode } from 'react'
import { Titlebar } from '@lucky/ui-primitives'
import { shell } from '@lucky/client-runtime/host.js'
import appIcon from '@lucky/assets/favicon.ico'
import { WindowProviders } from './providers.js'
import { windowTitle } from './window-title.js'
import './style-console.css'

export function StandardWindowFrame({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <WindowProviders>
      <div className="console-lucky">
        {shell === null ? null : (
          <Titlebar
            variant="standard"
            title={windowTitle(window.location.search)}
            icon={<img src={appIcon} alt="Lucky" draggable={false} />}
          />
        )}
        <div className="console-lucky-body">{children}</div>
      </div>
    </WindowProviders>
  )
}
