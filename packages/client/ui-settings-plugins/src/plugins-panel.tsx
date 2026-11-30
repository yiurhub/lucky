// 插件 — lucky-agent 插件的安装、卸载、更新、版本与构建许可。
// 页面结构、卡片、弹窗与文案按 dsh 的 plugin manager 设计，不另造一套。

import { useCallback, useEffect, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import { Button, Icon, Modal, TextInput } from '@lucky/ui-primitives'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { restGet, restWrite } from '@lucky/client-runtime/apis/rest.js'
import { getBuiltinPluginInfo } from '@lucky/client-runtime/plugins/host.js'
import css from './plugins-panel.module.css'

interface InstalledPlugin {
  id: string
  version: string
  description?: string
  spec: string
  dir: string
  file?: string
  hostEntry?: string
  bundlePatches?: string[]
  windows?: unknown[]
}

interface SearchRow {
  id: string
  version: string
  description?: string
  publisher?: string
}

interface InstallResult {
  output: string
  plugin: InstalledPlugin | null
  pendingBuilds?: string[]
}

interface BuildsResult {
  output: string
  pendingBuilds: string[]
}

interface Versions {
  installed: string | null
  versions: string[]
  latest: string | null
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** A local directory, git URL, or tarball is installed directly; a keyword is
 *  searched on npm. The result row carries the install action either way. */
function isDirectSpec(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/])/u.test(value)
    || /^(?:github|gitlab|bitbucket|gist):/iu.test(value)
    || /^(?:git\+|git@|https?:\/\/)/iu.test(value)
    || /\.(?:tgz|tar\.gz)(?:#.*)?$/iu.test(value)
}

function capabilities(plugin: InstalledPlugin): string[] {
  return [
    ...(plugin.file === undefined ? [] : ['client']),
    ...(plugin.hostEntry === undefined ? [] : ['host']),
    ...(plugin.bundlePatches === undefined ? [] : ['bundle']),
  ]
}

export function PluginsPanel(): React.JSX.Element {
  const builtins = getBuiltinPluginInfo()
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([])
  const [builds, setBuilds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchRow[] | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [pendingUninstall, setPendingUninstall] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const [body, buildBody] = await Promise.all([
      restGet<{ plugins?: InstalledPlugin[] }>('/api/v1/plugins'),
      restGet<{ builds?: string[] }>('/api/v1/plugins/builds'),
    ])
    setPlugins(Array.isArray(body?.plugins) ? body.plugins : [])
    setBuilds(Array.isArray(buildBody?.builds) ? buildBody.builds : [])
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  // An install/remove from another window (or the API) still refreshes this
  // list; the panel's own actions refresh after their response.
  useEffect(() => connectEvents(
    (event) => { if (event === 'plugins.changed') void refresh() },
    () => undefined,
    undefined,
    { sessionFilter: false },
  ), [refresh])

  // dsh's list rises in with a short stagger; cards are the page's only
  // animated surface, and reduced-motion keeps them static.
  useEffect(() => {
    const root = pageRef.current
    if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const cards = root.querySelectorAll('[data-plugin-card]')
    const animation = animate(cards, {
      opacity: [0, 1],
      translateY: [6, 0],
      duration: 180,
      delay: stagger(18),
      ease: 'outQuad',
    })
    return () => { animation.pause() }
  }, [plugins, builtins, builds])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    setOutput('')
    try {
      await action()
      await refresh()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const install = (value: string): Promise<void> => run(async () => {
    const res = await restWrite<InstallResult>('POST', '/api/v1/plugins/install', { spec: value })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output)
    setBuilds(res.data.pendingBuilds ?? [])
    setQuery('')
    setHits(null)
  })

  const allowBuilds = (): Promise<void> => run(async () => {
    const res = await restWrite<BuildsResult>('POST', '/api/v1/plugins/allow-builds', { names: builds })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output)
    setBuilds(res.data.pendingBuilds)
  })

  const remove = (id: string): Promise<void> => run(async () => {
    const res = await restWrite<{ output: string }>('POST', '/api/v1/plugins/remove', { id })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output)
  })

  const update = (id: string): Promise<void> => run(async () => {
    const res = await restWrite<{ output: string }>('POST', '/api/v1/plugins/update', { id })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output)
  })

  const showVersions = (id: string): Promise<void> => run(async () => {
    const versions = await restGet<Versions>(`/api/v1/plugins/versions?id=${encodeURIComponent(id)}`)
    if (versions === null) throw new Error('读取版本失败')
    setOutput([
      `${id}：已安装 ${versions.installed ?? '—'}，最新 ${versions.latest ?? '—'}`,
      versions.versions.slice(-20).join('\n'),
    ].join('\n\n'))
  })

  const discover = (): Promise<void> => run(async () => {
    const body = await restGet<{ plugins?: SearchRow[] }>(
      `/api/v1/plugins/search?q=${encodeURIComponent(query)}`,
    )
    if (body === null) throw new Error('搜索失败')
    setHits(Array.isArray(body.plugins) ? body.plugins : [])
  })

  const directSpec = isDirectSpec(query.trim())

  return (
    <section className="panel-page">
      <div ref={pageRef} className={css.page}>
        <header className={css.pageHead}>
          <div className={css.pageHeading}>
            <h3 className={css.pageTitle}>插件</h3>
            <p className={css.pageIntro}>
              {plugins.length} 个已安装 · {builtins.length} 个内置 · 管理本机插件、版本与构建许可。
            </p>
          </div>
          <div className={css.toolbar}>
            <Button variant="primary" disabled={busy} onClick={() => { setSearchOpen(true) }}>
              搜索插件
            </Button>
          </div>
        </header>

        {builds.length === 0 ? null : (
          <div className={css.approval} role="group" aria-label="安装脚本需要许可">
            <span className={css.approvalTitle}>安装脚本需要许可</span>
            <p className={css.approvalText}>这些包包含安装脚本，pnpm 尚未执行。</p>
            <div className={css.approvalChips}>
              {builds.map(name => <span key={name} className={css.approvalChip}>{name}</span>)}
            </div>
            <p className={css.approvalText}>
              允许后，脚本会以你的权限在这里运行，许可会保存在当前 profile。只允许你信任的包。
            </p>
            <Button variant="primary" disabled={busy} onClick={() => void allowBuilds()}>
              允许这些脚本并重试
            </Button>
          </div>
        )}

        <section className={css.group}>
          <div className={css.groupHead}>
            <span className={css.groupTitle}>已安装</span>
            <span className={css.groupCount}>{plugins.length}</span>
          </div>
          {plugins.length === 0 ? (
            <p className={css.empty}>还没有安装插件。</p>
          ) : (
            <ul className={css.cards}>
              {plugins.map(plugin => (
                <li key={plugin.id} className={css.card} data-plugin-card>
                  <div className={css.cardHead}>
                    <span className={css.cardIcon} aria-hidden>
                      <Icon name="nav-plugins" size={22} />
                    </span>
                    <div className={css.cardMain}>
                      <div className={css.titleRow}>
                        <span className={css.cardTitle}>{plugin.id}</span>
                        <span className={css.version}>v{plugin.version}</span>
                        {capabilities(plugin).map(tag => <span key={tag} className={css.tag}>{tag}</span>)}
                      </div>
                      {plugin.description === undefined ? null : <span className={css.cardDesc}>{plugin.description}</span>}
                      <span className={css.cardMeta}>
                        {plugin.spec}
                        {plugin.windows === undefined ? '' : ` · ${plugin.windows.length} 个窗口`}
                      </span>
                    </div>
                    <div className={css.cardEnd}>
                      <Button size="sm" disabled={busy} onClick={() => void showVersions(plugin.id)}>版本</Button>
                      <Button size="sm" disabled={busy} onClick={() => void update(plugin.id)}>更新</Button>
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => { setPendingUninstall(plugin.id) }}>
                        卸载
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={css.group}>
          <div className={css.groupHead}>
            <span className={css.groupTitle}>内置插件</span>
            <span className={css.groupCount}>{builtins.length}</span>
          </div>
          <ul className={css.cards}>
            {builtins.map(plugin => (
              <li key={plugin.id} className={css.card} data-plugin-card>
                <div className={css.cardHead}>
                  <span className={css.cardIcon} aria-hidden>
                    <Icon name="nav-plugins" size={22} />
                  </span>
                  <div className={css.cardMain}>
                    <div className={css.titleRow}>
                      <span className={css.cardTitle}>{plugin.id}</span>
                      {plugin.version === undefined ? null : <span className={css.version}>v{plugin.version}</span>}
                      <span className={css.tag}>builtin</span>
                    </div>
                    {plugin.description === undefined ? null : <span className={css.cardDesc}>{plugin.description}</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        {error === '' ? null : (
          <p className={css.failure} role="alert">
            <Icon name="info" size={14} />
            <span>{error}</span>
          </p>
        )}
        {output === '' ? null : <pre className={css.log}>{output}</pre>}
      </div>

      <Modal
        open={searchOpen}
        title="搜索插件"
        size="md"
        shellClassName={css.searchModal}
        hideConfirm
        onClose={() => { setSearchOpen(false) }}
        onConfirm={() => { void discover() }}
      >
        <div className={css.searchBar}>
          <TextInput
            value={query}
            onChange={setQuery}
            placeholder="搜索 npm 上的 lucky-agent 包，或输入本地目录 / git URL / tarball"
            aria-label="搜索插件"
          />
          <Button disabled={busy} onClick={() => { void discover() }}>搜索</Button>
        </div>
        <p className={css.note} role="note">
          <Icon name="alert-triangle" size={14} />
          <span>只安装你信任的插件；安装会以你的权限运行。host 面还需 lucky.bundle.patch。</span>
        </p>

        {directSpec ? (
          <ul className={css.cards}>
            <li className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardIcon} aria-hidden>
                  <Icon name="nav-plugins" size={22} />
                </span>
                <div className={css.cardMain}>
                  <div className={css.titleRow}><span className={css.cardTitle}>安装来源</span></div>
                  <span className={css.cardMeta}>{query.trim()}</span>
                </div>
                <div className={css.cardEnd}>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => { void install(query.trim()).finally(() => { setSearchOpen(false) }) }}
                  >
                    安装
                  </Button>
                </div>
              </div>
            </li>
          </ul>
        ) : null}

        {hits === null ? null : hits.length === 0 ? (
          <p className={css.empty}>没有找到带 lucky-agent 的包。</p>
        ) : (
          <ul className={css.cards}>
            {hits.map(hit => (
              <li key={hit.id} className={css.card}>
                <div className={css.cardHead}>
                  <span className={css.cardIcon} aria-hidden>
                    <Icon name="nav-plugins" size={22} />
                  </span>
                  <div className={css.cardMain}>
                    <div className={css.titleRow}>
                      <span className={css.cardTitle}>{hit.id}</span>
                      <span className={css.version}>v{hit.version}</span>
                    </div>
                    {hit.description === undefined ? null : <span className={css.cardDesc}>{hit.description}</span>}
                    {hit.publisher === undefined ? null : <span className={css.cardMeta}>{hit.publisher}</span>}
                  </div>
                  <div className={css.cardEnd}>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => { void install(hit.id).finally(() => { setSearchOpen(false) }) }}
                    >
                      安装
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <Modal
        open={pendingUninstall !== null}
        title={pendingUninstall === null ? '' : `卸载 ${pendingUninstall}？`}
        size="sm"
        confirmLabel="卸载"
        confirmVariant="danger"
        onClose={() => { setPendingUninstall(null) }}
        onConfirm={() => {
          const id = pendingUninstall
          setPendingUninstall(null)
          if (id !== null) void remove(id)
        }}
      >
        <p className={css.confirmText}>卸载后它提供的能力会立即消失。</p>
      </Modal>
    </section>
  )
}
