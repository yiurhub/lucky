/** The shared chrome an installed plugin's window body gets by default: the
 *  standard titlebar plus the same providers the console uses. A built-in
 *  window that draws its own document registers with `chrome: 'none'`
 *  instead. */

import type { ReactNode } from 'react'
import { Titlebar } from '@lucky/ui-primitives'
import { shell } from '@lucky/client-runtime/host.js'
import luckyIcon from '@lucky/assets/favicon.ico'
import { WindowProviders } from './providers.js'
import './style-console.css'

export function StandardWindowFrame({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <WindowProviders>
      <div className="console-lucky">
        {shell === null ? null : (
          <Titlebar
            variant="standard"
            title="Lucky Live2D"
            icon={<img src={luckyIcon} alt="Lucky" draggable={false} />}
          />
        )}
        <div className="console-lucky-body">{children}</div>
      </div>
    </WindowProviders>
  )
}
