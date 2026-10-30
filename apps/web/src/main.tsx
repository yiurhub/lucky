import * as React from 'react'
import * as ReactDOMClient from 'react-dom/client'
import * as ReactJSXRuntime from 'react/jsx-runtime'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import luckyIcon from './brand.js'
import * as uiPrimitives from '@lucky/ui-primitives'
import * as uiComponents from '@lucky/ui-components'
import * as clientRuntime from '@lucky/client-runtime'
import * as contractsTypes from '@lucky/contracts/types.js'
import { bootClientPlugins, clientWindows } from '@lucky/client-runtime/plugins/host.js'
import { StoresProvider } from '@lucky/client-runtime/stores/index.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import { shell } from '@lucky/client-runtime/host.js'
import '@lucky/ui-theme/dsh-theme.css'
import './style.css'
import '@lucky/chat/generative-ui/gu.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5000, retry: 1 } },
})
const { createRoot } = ReactDOMClient

// live2dcubismcore is imported (as a side-effect) inside renderer/live2d/stage.ts
// so non-pet windows (console, ask, flyout, bubbles) don't pay for
// the Cubism WASM on every window boot.

const params = new URLSearchParams(window.location.search)
const winName = params.get('window') ?? ''
// Stamp the html element so per-window CSS (pointer-events, user-select)
// can target this document. The pet window leaves it blank so the global
// passthrough `pointer-events: none` applies; secondary windows opt back in
// via html[data-window='<name>'] rules.
document.documentElement.dataset.window = winName
// Apply the dsh theme mode (light/dark) first — ensures the correct token
// cascade is active before any component paints.  The theme is shared
// across all windows via localStorage.
applyDshTheme()
// Connect the dsh theme token bridge — receives community theme plugin
// overrides from the agents window and applies them locally.
connectDshThemeBridge()

// Live cross-window theme sync: a theme selected in the console writes the
// shared theme localStorage keys; every other window re-applies on the
// storage event so theme CSS follows without a restart.
window.addEventListener('storage', (e) => {
  // dsh theme key changed — re-apply the theme
  if (e.key === 'dsh:theme-mode') {
    applyDshTheme()
  }
})

// The frozen module table a plugin bundle's `require` resolves against.
const pluginModules = {
  'react': React,
  'react/jsx-runtime': ReactJSXRuntime,
  'react-dom/client': ReactDOMClient,
  '@lucky/ui-primitives': uiPrimitives,
  '@lucky/ui-components': uiComponents,
  '@lucky/client-runtime': clientRuntime,
  '@lucky/contracts/types.js': contractsTypes,
}

// Shell-owned helper windows render only what the shell feeds them; the pet
// (''), the console and every plugin-declared window boot the bundles.
const SHELL_WINDOWS = new Set(['agents', 'flyout', 'ask', 'approval', 'bubbles'])
const pluginBoot: Promise<unknown> = SHELL_WINDOWS.has(winName)
  ? Promise.resolve()
  : bootClientPlugins(pluginModules, winName).catch((e: unknown) => {
    console.error('[lucky] client plugin boot failed', e)
  })

const target = document.getElementById('app')
if (!target) throw new Error('#app not found')

if (winName === 'console') {
  // Console (settings) window — frameless with the shared standard titlebar.
  // style-console.css is console-only (persona/home/card styles).
  void Promise.all([
    import('@web/pages/window/settings'),
    import('@lucky/ui-primitives'),
    import('@lucky/ui-settings/general-panel.js'),
    import('./style-console.css'),
    import('./style-console-panels.css'),
    pluginBoot,
  ]).then(([{ Settings }, { Titlebar }]) => {
    createRoot(target).render(
      <StoresProvider>
        <QueryClientProvider client={queryClient}>
          <div className="console-lucky">
            {/* The titlebar is this window's OS chrome — a shell draws it,
                a browser tab already has one. */}
            {shell === null ? null : (
              <Titlebar
                variant="standard"
                title="Lucky Live2D"
                icon={<img src={luckyIcon} alt="Lucky" draggable={false} />}
              />
            )}
            <div className="console-lucky-body">
              <Settings />
            </div>
          </div>
        </QueryClientProvider>
      </StoresProvider>,
    )
  })
} else if (winName === 'agents') {
  // Agents window — the shared standard titlebar, and the waiting state below
  // it. The dsh app is not in this document: main attaches it as a child
  // WebContentsView under the titlebar once the host reports ready.
  void Promise.all([
    import('@web/pages/window/agents-shell'),
    import('@lucky/ui-primitives'),
    import('./style-console.css'),
  ]).then(([{ AgentsShell }]) => {
    createRoot(target).render(
      <StoresProvider>
        <QueryClientProvider client={queryClient}>
          <AgentsShell />
        </QueryClientProvider>
      </StoresProvider>,
    )
  })
} else if (winName === 'flyout') {
  // Self-contained — no StoresProvider. The persona flyout reads personas
  // via IPC; the TTS flyout gets its initial state via the 'flyout:init'
  // event. Keeps the flyout window light (no Live2D store boot).
  const kind = params.get('kind') ?? ''
  void Promise.all([import('@web/pages/flyout/flyout'), import('./style-console.css')]).then(([{ FlyoutRoot }]) => {
    createRoot(target).render(<FlyoutRoot kind={kind} />)
  })
} else if (winName === 'ask') {
  void import('@web/pages/window/ask-window').then(({ AskWindow }) => {
    createRoot(target).render(<AskWindow />)
  })
} else if (winName === 'approval') {
  void import('@web/pages/window/approval-window').then(({ ApprovalWindow }) => {
    createRoot(target).render(<ApprovalWindow />)
  })
} else if (winName === 'bubbles') {
  // Fed entirely by IPC events (bubble:messages / bubble:anchor) from the
  // pet window via the main process. Paints chat bubbles over the desktop,
  // outside the pet's small rect.
  void import('@lucky/ui-components/bubble-overlay.js').then(({ BubbleOverlay }) => {
    createRoot(target).render(<BubbleOverlay />)
  })
} else if (winName !== '') {
  // A plugin-declared window: its bundle registers a body on `clientWindows`
  // during boot, then this document renders it under the standard chrome.
  void Promise.all([import('@lucky/ui-primitives'), import('./style-console.css'), pluginBoot]).then(([{ Titlebar }]) => {
    const win = clientWindows.get(winName)
    if (!win) {
      console.error(`[lucky] window plugin not found: ${winName}`)
      createRoot(target).render(<div className="settings-panel-error">window plugin not found: {winName}</div>)
      return
    }
    createRoot(target).render(
      <StoresProvider>
        <QueryClientProvider client={queryClient}>
          <div className="console-lucky">
            {shell === null ? null : (
              <Titlebar
                variant="standard"
                title="Lucky Live2D"
                icon={<img src={luckyIcon} alt="Lucky" draggable={false} />}
              />
            )}
            <div className="console-lucky-body">{win.render(params)}</div>
          </div>
        </QueryClientProvider>
      </StoresProvider>,
    )
  })
} else {
  // Pet window.
  void Promise.all([import('@web/app'), pluginBoot]).then(([{ default: App }]) => {
    createRoot(target).render(
      <StoresProvider>
        <App />
      </StoresProvider>,
    )
  })
}
