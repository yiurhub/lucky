// 插件 — dsh's own PluginManagerPage rendered from its source, wired to
// lucky's provider layer by `bridge.ts`. Lucky keeps no plugin UI of its own:
// the page, cards, detail view, install/update dialogs, build approval and
// terminal log are dsh's; lucky supplies its plugin list and the two extras
// through dsh's extension slots — npm `lucky-agent` search (`plugins.add.actions`)
// and built-in plugin details (`plugins.item`).

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { PluginManagerPage } from './dsh/PluginManagerPage.js'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import dshCss from '@deepseek-ai/dsh-client-ui-plugin-manager/src/client/PluginManagerPage.module.css'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { getBuiltinPluginInfo } from '@lucky/client-runtime/plugins/host.js'
import { getLocaleSnapshot, subscribeLocale } from '@lucky/client-runtime/i18n.js'
import { invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { createPluginsBridge, dshTranslator, mergeBuiltins, type BuiltinPlugin } from './bridge.js'
import { LuckySearchDialog, LuckySearchMenuItem, type SearchHit } from './lucky-search.js'

/** Built-in plugins have no dsh configuration page; dsh's `plugins.item` slot
 *  supplies their summary and detail body (reusing dsh's own card classes). */
function renderBuiltinItem(
  owner: { view?: string } | undefined,
  opts: { only?: string; entryKey?: string } | undefined,
  lookup: (id: string) => BuiltinPlugin | undefined,
): ReactNode {
  const id = opts?.only ?? opts?.entryKey
  if (id === undefined) return null
  const info = lookup(id)
  if (info === undefined) return null
  if (owner?.view === 'summary') return info.description ?? ''
  return (
    <div>
      {info.version === undefined || info.version === ''
        ? null
        : <Tag tone="quiet" className={dshCss.statusTag}>{`v${info.version}`}</Tag>}
      {info.description === undefined || info.description === '' ? null : (
        <p className={dshCss.cardDesc}>{info.description}</p>
      )}
    </div>
  )
}

export function PluginsPanel(): React.JSX.Element {
  useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot)
  const locale = getLocaleSnapshot().locale
  const [bridge] = useState(() => createPluginsBridge())
  const [searchOpen, setSearchOpen] = useState(false)

  useEffect(() => () => { bridge.dispose() }, [bridge])

  useEffect(() => {
    let alive = true
    void invokeOrNull<{ builtins?: BuiltinPlugin[] }>('plugins.list').then((body) => {
      if (!alive) return
      bridge.setBuiltins(mergeBuiltins(
        Array.isArray(body?.builtins) ? body.builtins : [],
        [...getBuiltinPluginInfo()],
      ))
    })
    return () => { alive = false }
  }, [bridge])

  useEffect(() => {
    let dropped = false
    const refresh = (): void => {
      bridge.controller.details.reset()
      if (bridge.controller.getSnapshot().status !== 'idle') void bridge.controller.load()
    }
    return connectEvents(
      (event, payload) => {
        if (event === 'plugins.changed' || event === 'plugin-manager.changed') {
          refresh()
          return
        }
        if (event === 'plugin-manager.install-chunk') {
          bridge.controller.appendLog(payload)
          return
        }
        if (event === 'plugin-manager.install-progress') {
          bridge.controller.installProgress(payload)
          return
        }
        if (event === 'plugin-manager.update-progress') {
          bridge.controller.updateProgress(payload)
        }
      },
      () => undefined,
      undefined,
      {
        sessionFilter: false,
        onState: (state) => {
          if (state === 'disconnected') {
            dropped = true
            return
          }
          if (state === 'connected' && dropped) {
            dropped = false
            refresh()
          }
        },
      },
    )
  }, [bridge])

  useRefreshOnActivate(() => {
    bridge.controller.details.reset()
    if (bridge.controller.getSnapshot().status !== 'idle') void bridge.controller.load()
  })

  const dshT = useMemo(() => dshTranslator(locale), [locale])

  // `renderSlot` stays identity-stable for the memoized page; the bridge's
  // built-in map and the dialog state are read live.
  const renderSlot = useCallback((key: string, owner: unknown, opts?: { only?: string; entryKey?: string }): ReactNode => {
    if (key === 'plugins.add.actions') {
      const slotOwner = owner as { onDismiss?: () => void } | undefined
      return (
        <LuckySearchMenuItem
          onSelect={() => {
            slotOwner?.onDismiss?.()
            setSearchOpen(true)
          }}
        />
      )
    }
    if (key === 'plugins.item') {
      return renderBuiltinItem(owner as { view?: string } | undefined, opts, id => bridge.builtin(id))
    }
    return null
  }, [bridge])

  const pageProps = useMemo(() => bridge.pageProps(dshT, renderSlot), [bridge, dshT, renderSlot])

  const installHit = useCallback((hit: SearchHit): void => {
    setSearchOpen(false)
    bridge.face.installFrom({
      spec: hit.id,
      title: hit.id,
      version: hit.version ?? '',
    })
  }, [bridge])

  return (
    <div data-plugin-panel style={{ height: '100%' }}>
      <PluginManagerPage {...pageProps} />
      <LuckySearchDialog
        open={searchOpen}
        onClose={() => { setSearchOpen(false) }}
        onInstall={installHit}
      />
    </div>
  )
}
