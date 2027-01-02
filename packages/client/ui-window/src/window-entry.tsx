/** Generic document entry for every Lucky window: theme, title, icon sprite,
 *  Cordis client plugin boot and the plugin-window fallback in one place. */

import { createRoot } from 'react-dom/client'
import {
  bootClientPlugins,
  clientWindows,
  setBuiltinPluginInfo,
  type BuiltinPluginInfo,
  type ModuleTableSource,
} from '@lucky/client-runtime/plugins/host.js'
import { subscribeLocale } from '@lucky/client-runtime/i18n.js'
import { applyDshTheme, connectDshThemeBridge } from '@lucky/ui-theme/theme.js'
import { mountWindow } from './mount.js'
import { resolveWindowTitle } from './window-title.js'
import { windowBootPolicy, type WindowBootPolicy, type WindowPluginRow } from './window-boot.js'

export interface WindowDocumentOptions {
  /** Fixed window name for dedicated HTML entries; omitted reads `?window=`. */
  readonly windowName?: string
  /** Built-in plugin rows the document may load. */
  readonly builtinPlugins: readonly WindowPluginRow[]
  /** Build-generated window names whose document is shell-owned. */
  readonly shellWindows?: readonly string[]
  /** Plugin metadata for the console's built-in plugin list. */
  readonly pluginInfo?: readonly BuiltinPluginInfo[]
  /** Frozen module table installed bundles resolve against. */
  readonly moduleTable?: ModuleTableSource
  /** Override the manifest-derived third-party bundle policy. */
  readonly thirdParty?: boolean
}

export interface WindowDocumentBoot {
  readonly windowName: string
  readonly policy: WindowBootPolicy
  /** Resolves once the built-in and (awaited) installed plugins are active. */
  readonly ready: Promise<unknown>
}

function installSpriteAfterPaint(): void {
  setTimeout(() => {
    void import('@lucky/ui-primitives/icon-sprite.js')
      .then((module) => { module.installIconSprite() })
      .catch(() => undefined)
  }, 0)
}

function renderMissingWindow(target: HTMLElement, windowName: string): void {
  // The pet is a transparent surface: a missing plugin leaves it empty rather
  // than painting an error over the desktop.
  if (windowName === '') return
  createRoot(target).render(<div className="settings-panel-error">window plugin not found: {windowName}</div>)
}

/**
 * Boot one window document through the Cordis client kernel.
 * @param options - Window identity and the build-composed plugin rows.
 * @returns Window name, resolved policy, and the plugin boot promise.
 */
export function bootWindowDocument(options: WindowDocumentOptions): WindowDocumentBoot {
  const params = new URLSearchParams(window.location.search)
  const windowName = options.windowName ?? params.get('window') ?? ''
  const policy = windowBootPolicy(options.builtinPlugins, windowName, options.shellWindows, options.thirdParty)

  const applyTitle = (): void => {
    document.title = resolveWindowTitle(window.location.search, windowName)
  }
  applyTitle()
  subscribeLocale(applyTitle)
  document.documentElement.dataset.window = windowName
  applyDshTheme()
  connectDshThemeBridge()
  installSpriteAfterPaint()
  if (options.pluginInfo !== undefined) setBuiltinPluginInfo(options.pluginInfo)

  const target = document.getElementById('app')
  if (!target) throw new Error('#app not found')

  const ready = bootClientPlugins(options.moduleTable ?? {}, windowName, {
    plugins: policy.selected.map(plugin => plugin.load()),
    thirdParty: policy.thirdParty,
    deferThirdParty: policy.deferThirdParty,
  }).catch((error: unknown) => {
    console.error('[lucky] client plugin boot failed', error)
  })

  void ready.then(() => {
    if (target.dataset.mounted === '1') return
    const win = clientWindows.get(windowName)
    if (win === undefined) {
      renderMissingWindow(target, windowName)
      return
    }
    mountWindow(() => win.render(params), win.chrome !== 'none')
  })

  return { windowName, policy, ready }
}
