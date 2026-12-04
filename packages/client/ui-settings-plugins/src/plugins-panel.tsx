// 插件 — lucky-agent 插件的安装、卸载、更新、版本与构建许可。
// 页面结构、卡片、弹窗与文案按 dsh 的 plugin manager 设计，不另造一套。

import { useCallback, useEffect, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Button, Icon, Modal, Skeleton, TextInput, useAdaptiveCount } from '@lucky/ui-primitives'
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
  enabled: boolean
}

/** dsh's inspect answer: what a spec is before anything installs. */
interface Inspection {
  spec: string
  name?: string
  version?: string
  description?: string
  client: boolean
  host: boolean
  bundle: boolean
  installed: boolean
  problem?: string
  error?: string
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

// Card pitch of the installed list (card + 2px stack gap), measured from the
// rendered skeleton after the first pass.
const PLUGIN_ROW_PX = 88

/** First-read placeholder: the installed card anatomy (icon, title, meta) at
 *  the real list's footprint, in the shared skeleton animation. */
function PluginsLoading(): React.JSX.Element {
  const [n, ref] = useAdaptiveCount({ rowHeight: PLUGIN_ROW_PX, min: 2, singleColumn: true, measurePitch: true })
  return (
    <div ref={ref} className={css.cards} role="status" aria-label="加载插件">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className={css.card} aria-hidden>
          <div className={css.cardHead}>
            <span className={css.cardIcon}>
              <Skeleton variant="circle" height={22} delay={i * 40} />
            </span>
            <div className={css.cardMain}>
              <Skeleton height={13} width={180} delay={i * 40} />
              <Skeleton height={10} width={260} style={{ marginTop: 8 }} delay={i * 40 + 40} />
              <Skeleton height={9} width={150} style={{ marginTop: 6 }} delay={i * 40 + 80} />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

export function PluginsPanel(): React.JSX.Element {
  const builtins = getBuiltinPluginInfo()
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([])
  const [root, setRoot] = useState('')
  const [builds, setBuilds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchRow[] | null>(null)
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [pendingUninstall, setPendingUninstall] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [installState, setInstallState] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')
  /** First read only: a later plugins.changed refresh keeps the painted list
   *  instead of flashing the skeleton back in. */
  const [loaded, setLoaded] = useState(false)
  /** The live install's correlation id; logs/states for any other install
   *  (another window) are ignored. */
  const requestRef = useRef('')

  const refresh = useCallback(async () => {
    const [body, buildBody] = await Promise.all([
      restGet<{ plugins?: InstalledPlugin[]; root?: string }>('/api/v1/plugins'),
      restGet<{ builds?: string[] }>('/api/v1/plugins/builds'),
    ])
    setPlugins(Array.isArray(body?.plugins) ? body.plugins : [])
    setRoot(typeof body?.root === 'string' ? body.root : '')
    setBuilds(Array.isArray(buildBody?.builds) ? buildBody.builds : [])
    setLoaded(true)
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  // An install/remove from another window (or the API) still refreshes this
  // list; the panel's own actions refresh after their response. Install logs
  // and states ride the same socket — dsh's install dialog shows the pnpm run
  // live instead of a spinner.
  useEffect(() => connectEvents(
    (event, payload) => {
      if (event === 'plugins.changed') {
        void refresh()
        return
      }
      if (event !== 'plugin-manager.install-log' && event !== 'plugin-manager.install-state') return
      const p = (payload ?? {}) as { requestId?: unknown; line?: unknown; state?: unknown }
      if (typeof p.requestId !== 'string' || p.requestId !== requestRef.current) return
      if (event === 'plugin-manager.install-state') {
        if (typeof p.state === 'string') setInstallState(p.state)
        return
      }
      if (typeof p.line === 'string') setOutput(prev => (prev === '' ? p.line as string : `${prev}\n${p.line as string}`))
    },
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
      setInstallState('')
    }
  }

  /** dsh's inspect step: read the spec before offering install. */
  const inspect = (value: string): Promise<void> => run(async () => {
    const body = await restGet<{ inspection?: Inspection; error?: string }>(
      `/api/v1/plugins/inspect?spec=${encodeURIComponent(value)}`,
    )
    if (body === null) throw new Error('检查失败')
    if (body.error !== undefined) throw new Error(body.error)
    setInspection(body.inspection ?? null)
  })

  const install = (value: string): Promise<void> => run(async () => {
    const requestId = randomUUID()
    requestRef.current = requestId
    setInstallState('installing')
    const res = await restWrite<InstallResult>('POST', '/api/v1/plugins/install', { spec: value, requestId })
    if (!res.ok) throw new Error(res.error)
    // Logs streamed over the event socket; the response's captured output is
    // the fallback when no log frame arrived.
    setOutput(prev => (prev === '' ? res.data.output : prev))
    setBuilds(res.data.pendingBuilds ?? [])
    setInspection(null)
    setQuery('')
    setHits(null)
  })

  const select = (id: string, enabled: boolean): Promise<void> => run(async () => {
    const res = await restWrite<{ enabled: boolean }>('POST', '/api/v1/plugins/select', { id, enabled })
    if (!res.ok) throw new Error(res.error)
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
    setInspection(null)
  })

  const directSpec = isDirectSpec(query.trim())

  return (
    <section className="panel-page">
      <div ref={pageRef} className={css.page}>
        <header className={css.pageHead}>
          <div className={css.pageHeading}>
            <h3 className={css.pageTitle}>插件</h3>
            <p className={css.pageIntro}>
              {plugins.length} 个已安装 · {builtins.length} 个内置 · 安装位置 {root || '—'}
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
          {!loaded ? (
            <PluginsLoading />
          ) : plugins.length === 0 ? (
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
                        {plugin.bundlePatches === undefined || plugin.enabled ? null : (
                          <span className={css.tag}>已停用</span>
                        )}
                      </div>
                      {plugin.description === undefined ? null : <span className={css.cardDesc}>{plugin.description}</span>}
                      <span className={css.cardMeta}>
                        {plugin.spec}
                        {plugin.windows === undefined ? '' : ` · ${plugin.windows.length} 个窗口`}
                      </span>
                    </div>
                    <div className={css.cardEnd}>
                      {plugin.bundlePatches === undefined ? null : (
                        <Button size="sm" disabled={busy} onClick={() => void select(plugin.id, !plugin.enabled)}>
                          {plugin.enabled ? '停用' : '启用'}
                        </Button>
                      )}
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
        onClose={() => { setSearchOpen(false); setInspection(null) }}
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
                    onClick={() => { void inspect(query.trim()) }}
                  >
                    检查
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
                      onClick={() => { void inspect(hit.id) }}
                    >
                      检查
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}

        {inspection === null ? null : (
          <ul className={css.cards}>
            <li className={css.card}>
              <div className={css.cardHead}>
                <span className={css.cardIcon} aria-hidden>
                  <Icon name="nav-plugins" size={22} />
                </span>
                <div className={css.cardMain}>
                  <div className={css.titleRow}>
                    <span className={css.cardTitle}>{inspection.name ?? inspection.spec}</span>
                    {inspection.version === undefined ? null : <span className={css.version}>v{inspection.version}</span>}
                    {inspection.client ? <span className={css.tag}>client</span> : null}
                    {inspection.host ? <span className={css.tag}>host</span> : null}
                    {inspection.bundle ? <span className={css.tag}>bundle</span> : null}
                  </div>
                  {inspection.description === undefined ? null : (
                    <span className={css.cardDesc}>{inspection.description}</span>
                  )}
                  <span className={css.cardMeta}>
                    {inspection.problem === undefined
                      ? inspection.spec
                      : `问题：${inspection.problem}${inspection.error === undefined ? '' : ` · ${inspection.error}`}`}
                  </span>
                </div>
                <div className={css.cardEnd}>
                  <Button size="sm" disabled={busy} onClick={() => { setInspection(null) }}>取消</Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || inspection.problem !== undefined}
                    onClick={() => { void install(inspection.spec).finally(() => { setSearchOpen(false) }) }}
                  >
                    安装
                  </Button>
                </div>
              </div>
            </li>
          </ul>
        )}

        {installState === '' && output === '' ? null : (
          <>
            <p className={css.note} role="status">{installState || '完成'}</p>
            {output === '' ? null : <pre className={css.log}>{output}</pre>}
          </>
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
