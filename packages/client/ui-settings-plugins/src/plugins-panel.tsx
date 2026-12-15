// 插件 — 只列 lucky 自己的插件：已安装的 lucky-agent 插件与 lucky 内置插件。
// 页面、卡片、标签、开关与弹窗直接使用 dsh 的 PluginManagerPage CSS 模块和
// dsh 的 UI primitives，列表数据来自 lucky 的插件路由（profile 的 lucky 面
// + 内置插件），不展示 dsh 官方 bundle 或 lucky 的 dsh 插件行。

import { useCallback, useEffect, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import {
  Button,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  Modal,
  PluginArtworkDefault,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'
import dshCss from '@deepseek-ai/dsh-client-ui-plugin-manager/src/client/PluginManagerPage.module.css'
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

interface BuiltinPlugin {
  id: string
  version?: string
  description?: string
}

/** dsh's `PluginSpecInspection` answer. */
interface Inspection {
  status: 'accepted' | 'refused'
  kind?: string
  name?: string
  version?: string
  description?: string
  bundle?: boolean | null
  problem?: string
  reason?: string
}

interface SearchRow {
  id: string
  version: string
  description?: string
  publisher?: string
}

interface InstallResult {
  output?: string
  bundle?: string | null
  pendingBuilds?: string[]
}

interface BuildsResult {
  output?: string
  pendingBuilds?: string[]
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

function InstalledCard({
  plugin,
  busy,
  onToggle,
  onVersions,
  onUpdate,
  onRemove,
}: {
  plugin: InstalledPlugin
  busy: boolean
  onToggle: (enabled: boolean) => void
  onVersions: () => void
  onUpdate: () => void
  onRemove: () => void
}): React.JSX.Element {
  const switchable = plugin.bundlePatches !== undefined && plugin.bundlePatches.length > 0
  return (
    <li className={`${dshCss.card} ${dshCss.cardLink}`} data-plugin-card data-plugin-package={plugin.id}>
      <div className={dshCss.cardHead}>
        <span className={dshCss.cardIcon} aria-hidden="true"><PluginArtworkDefault size={30} /></span>
        <div className={dshCss.cardMain}>
          <div className={dshCss.titleRow}>
            <span className={dshCss.cardTitle}>{plugin.id}</span>
            <Tag tone="quiet" className={dshCss.statusTag}>v{plugin.version}</Tag>
            {capabilities(plugin).map(tag => (
              <Tag key={tag} tone="outline" className={dshCss.statusTag}>{tag}</Tag>
            ))}
            {!switchable ? null : plugin.enabled
              ? <Tag tone="success" className={dshCss.statusTag}>已启用</Tag>
              : <Tag tone="neutral" className={dshCss.statusTag}>已停用</Tag>}
          </div>
          {plugin.description === undefined || plugin.description === '' ? null : (
            <span className={dshCss.cardDesc}>{plugin.description}</span>
          )}
          <span className={dshCss.cardDesc}>
            {plugin.spec}
            {plugin.windows === undefined ? '' : ` · ${plugin.windows.length} 个窗口`}
          </span>
        </div>
        <div className={dshCss.cardEnd}>
          {switchable ? (
            <Switch
              checked={plugin.enabled}
              onChange={onToggle}
              label={`${plugin.enabled ? '停用' : '启用'} ${plugin.id}`}
              disabled={busy}
            />
          ) : null}
          <Button variant="ghost" size="sm" disabled={busy} onClick={onVersions}>版本</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onUpdate}>更新</Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-label={`卸载 ${plugin.id}`}
            icon={<IconTrashOutlineRegular size={14} />}
            onClick={onRemove}
          />
        </div>
      </div>
    </li>
  )
}

function BuiltinCard({
  id,
  version,
  description,
}: {
  id: string
  version?: string
  description?: string
}): React.JSX.Element {
  return (
    <li className={dshCss.card} data-plugin-card data-plugin-builtin={id}>
      <div className={dshCss.cardHead}>
        <span className={dshCss.cardIcon} aria-hidden="true"><PluginArtworkDefault size={30} /></span>
        <div className={dshCss.cardMain}>
          <div className={dshCss.titleRow}>
            <span className={dshCss.cardTitle}>{id}</span>
            {version === undefined ? null : <Tag tone="quiet" className={dshCss.statusTag}>v{version}</Tag>}
            <Tag tone="neutral" className={dshCss.statusTag}>内置</Tag>
          </div>
          {description === undefined || description === '' ? null : (
            <span className={dshCss.cardDesc}>{description}</span>
          )}
        </div>
      </div>
    </li>
  )
}

export function PluginsPanel(): React.JSX.Element {
  const clientBuiltins = getBuiltinPluginInfo()
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([])
  const [builtins, setBuiltins] = useState<BuiltinPlugin[]>([])
  const [root, setRoot] = useState('')
  const [builds, setBuilds] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchRow[] | null>(null)
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [inspectedSpec, setInspectedSpec] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [pendingUninstall, setPendingUninstall] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [installState, setInstallState] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const requestRef = useRef('')

  const refresh = useCallback(async () => {
    const [body, buildBody] = await Promise.all([
      restGet<{ plugins?: InstalledPlugin[]; root?: string; builtins?: BuiltinPlugin[]; error?: string }>('/api/v1/plugins'),
      restGet<{ builds?: string[] }>('/api/v1/plugins/builds'),
    ])
    if (body?.error !== undefined) throw new Error(body.error)
    setPlugins(Array.isArray(body?.plugins) ? body.plugins : [])
    setBuiltins(Array.isArray(body?.builtins) ? body.builtins : [])
    setRoot(typeof body?.root === 'string' ? body.root : '')
    setBuilds(Array.isArray(buildBody?.builds) ? buildBody.builds : [])
    setLoaded(true)
  }, [])

  useEffect(() => { void refresh().catch((e: unknown) => { setError(errorText(e)); setLoaded(true) }) }, [refresh])

  useEffect(() => connectEvents(
    (event, payload) => {
      if (event === 'plugins.changed') {
        void refresh().catch((e: unknown) => { setError(errorText(e)) })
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

  useEffect(() => {
    const el = pageRef.current
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const cards = el.querySelectorAll('[data-plugin-card]')
    const animation = animate(cards, {
      opacity: [0, 1],
      translateY: [6, 0],
      duration: 180,
      delay: stagger(18),
      ease: 'outQuad',
    })
    return () => { animation.pause() }
  }, [plugins, builtins, loaded])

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

  const inspect = (value: string): Promise<void> => run(async () => {
    const body = await restGet<{ inspection?: Inspection; error?: string }>(
      `/api/v1/plugins/inspect?spec=${encodeURIComponent(value)}`,
    )
    if (body === null) throw new Error('检查失败')
    if (body.error !== undefined) throw new Error(body.error)
    setInspectedSpec(value)
    setInspection(body.inspection ?? null)
  })

  const install = (value: string): Promise<void> => run(async () => {
    const requestId = randomUUID()
    requestRef.current = requestId
    setInstallState('installing')
    const res = await restWrite<InstallResult>('POST', '/api/v1/plugins/install', { spec: value, requestId })
    if (!res.ok) throw new Error(res.error)
    setOutput(prev => (prev === '' ? (res.data.output ?? '') : prev))
    setBuilds(res.data.pendingBuilds ?? [])
    setInspection(null)
    setQuery('')
    setHits(null)
  })

  const select = (id: string, enabled: boolean): Promise<void> => run(async () => {
    const res = await restWrite<{ enabled?: boolean; error?: string }>('POST', '/api/v1/plugins/select', { id, enabled })
    if (!res.ok) throw new Error(res.error)
  })

  const allowBuilds = (): Promise<void> => run(async () => {
    const res = await restWrite<BuildsResult>('POST', '/api/v1/plugins/allow-builds', { names: builds })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output ?? '')
    setBuilds(res.data.pendingBuilds ?? [])
  })

  const remove = (id: string): Promise<void> => run(async () => {
    const res = await restWrite<{ output?: string; error?: string }>('POST', '/api/v1/plugins/remove', { id })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output ?? '')
  })

  const update = (id: string): Promise<void> => run(async () => {
    const res = await restWrite<{ output?: string; error?: string }>('POST', '/api/v1/plugins/update', { id })
    if (!res.ok) throw new Error(res.error)
    setOutput(res.data.output ?? '')
  })

  const showVersions = (id: string): Promise<void> => run(async () => {
    const versions = await restGet<Versions & { error?: string }>(`/api/v1/plugins/versions?id=${encodeURIComponent(id)}`)
    if (versions === null) throw new Error('读取版本失败')
    if (versions.error !== undefined) throw new Error(versions.error)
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

  const builtinIds = new Set(builtins.map(row => row.id))
  const builtinRows: BuiltinPlugin[] = [
    ...builtins,
    ...clientBuiltins.filter(row => !builtinIds.has(row.id)),
  ]
  const directSpec = isDirectSpec(query.trim())

  return (
    <div ref={pageRef} className={`${dshCss.page} ${css.pageFit}`} data-plugin-panel>
      <header className={dshCss.pageHead} data-window-drag>
        <div className={dshCss.pageHeading}>
          <h1 className={dshCss.pageTitle}>插件</h1>
          <div className={dshCss.pageIntro}>
            <span>{plugins.length} 个已安装 · {builtinRows.length} 个内置 · 安装位置 {root || '—'}</span>
          </div>
        </div>
        <div className={dshCss.toolbar}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            icon={<IconRefreshOutlineRegular size={13} />}
            onClick={() => { void run(async () => { await refresh() }) }}
          >
            刷新
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            icon={<IconPlusOutlineRegular size={13} />}
            onClick={() => { setSearchOpen(true) }}
          >
            添加插件
          </Button>
        </div>
      </header>

      {builds.length === 0 ? null : (
        <div className={css.approval} role="group" aria-label="安装脚本需要许可">
          <span className={css.approvalTitle}>安装脚本需要许可</span>
          <p className={css.approvalText}>这些包包含安装脚本，pnpm 尚未执行。</p>
          <div className={css.approvalChips}>
            {builds.map(name => <Tag key={name} tone="outline">{name}</Tag>)}
          </div>
          <p className={css.approvalText}>
            允许后，脚本会以你的权限在这里运行，许可会保存在当前 profile。只允许你信任的包。
          </p>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void allowBuilds()}>
            允许这些脚本并重试
          </Button>
        </div>
      )}

      <div className={dshCss.installedPanel}>
        <section className={dshCss.group}>
          <div className={dshCss.groupHead}>
            <h3 className={dshCss.groupTitle}>已安装</h3>
          </div>
          {!loaded ? null : plugins.length === 0 ? (
            <p className={dshCss.empty}>还没有安装插件。</p>
          ) : (
            <ul className={dshCss.cards}>
              {plugins.map(plugin => (
                <InstalledCard
                  key={plugin.id}
                  plugin={plugin}
                  busy={busy}
                  onToggle={(enabled) => { void select(plugin.id, enabled) }}
                  onVersions={() => { void showVersions(plugin.id) }}
                  onUpdate={() => { void update(plugin.id) }}
                  onRemove={() => { setPendingUninstall(plugin.id) }}
                />
              ))}
            </ul>
          )}
        </section>

        <section className={dshCss.group}>
          <div className={dshCss.groupHead}>
            <h3 className={dshCss.groupTitle}>内置插件</h3>
          </div>
          <ul className={dshCss.cards}>
            {builtinRows.map(row => (
              <BuiltinCard key={row.id} id={row.id} version={row.version} description={row.description} />
            ))}
          </ul>
        </section>
      </div>

      {error === '' ? null : (
        <p className={css.failure} role="alert">
          <IconWarningOutlineRegular size={14} />
          <span>{error}</span>
        </p>
      )}
      {output === '' ? null : <pre className={css.log}>{output}</pre>}

      <Modal
        open={searchOpen}
        title="添加插件"
        closeLabel="关闭"
        onClose={() => { setSearchOpen(false); setInspection(null) }}
      >
        <div className={css.modalBody}>
          <div className={css.searchBar}>
            <Input
              className={css.searchInput}
              value={query}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setQuery(e.currentTarget.value) }}
              placeholder="搜索 npm 上的 lucky-agent 包，或输入本地目录 / git URL / tarball"
              aria-label="搜索插件"
            />
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void discover() }}>搜索</Button>
          </div>
          <p className={css.note} role="note">
            <IconWarningOutlineRegular size={14} />
            <span>只安装你信任的插件；安装会以你的权限运行。host 面需声明 dsh.bundle.patch。</span>
          </p>

          {directSpec ? (
            <ul className={dshCss.cards}>
              <li className={`${dshCss.card} ${dshCss.cardLink}`}>
                <div className={dshCss.cardHead}>
                  <span className={dshCss.cardIcon} aria-hidden="true"><PluginArtworkDefault size={30} /></span>
                  <div className={dshCss.cardMain}>
                    <div className={dshCss.titleRow}><span className={dshCss.cardTitle}>安装来源</span></div>
                    <span className={dshCss.cardDesc}>{query.trim()}</span>
                  </div>
                  <div className={dshCss.cardEnd}>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => { void inspect(query.trim()) }}>
                      检查
                    </Button>
                  </div>
                </div>
              </li>
            </ul>
          ) : null}

          {hits === null ? null : hits.length === 0 ? (
            <p className={dshCss.empty}>没有找到带 lucky-agent 的包。</p>
          ) : (
            <ul className={dshCss.cards}>
              {hits.map(hit => (
                <li key={hit.id} className={`${dshCss.card} ${dshCss.cardLink}`}>
                  <div className={dshCss.cardHead}>
                    <span className={dshCss.cardIcon} aria-hidden="true"><PluginArtworkDefault size={30} /></span>
                    <div className={dshCss.cardMain}>
                      <div className={dshCss.titleRow}>
                        <span className={dshCss.cardTitle}>{hit.id}</span>
                        <Tag tone="quiet" className={dshCss.statusTag}>v{hit.version}</Tag>
                      </div>
                      {hit.description === undefined ? null : <span className={dshCss.cardDesc}>{hit.description}</span>}
                    </div>
                    <div className={dshCss.cardEnd}>
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => { void inspect(hit.id) }}>
                        检查
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {inspection === null ? null : (
            <ul className={dshCss.cards}>
              <li className={`${dshCss.card} ${dshCss.cardLink}`}>
                <div className={dshCss.cardHead}>
                  <span className={dshCss.cardIcon} aria-hidden="true"><PluginArtworkDefault size={30} /></span>
                  <div className={dshCss.cardMain}>
                    <div className={dshCss.titleRow}>
                      <span className={dshCss.cardTitle}>{inspection.name ?? inspectedSpec}</span>
                      {inspection.version === undefined ? null : (
                        <Tag tone="quiet" className={dshCss.statusTag}>v{inspection.version}</Tag>
                      )}
                      {inspection.status === 'accepted' && inspection.bundle !== false
                        ? <Tag tone="info" className={dshCss.statusTag}>bundle</Tag>
                        : null}
                    </div>
                    {inspection.description === undefined ? null : (
                      <span className={dshCss.cardDesc}>{inspection.description}</span>
                    )}
                    <span className={dshCss.cardDesc}>
                      {inspection.status === 'refused'
                        ? `问题：${inspection.problem ?? ''}${inspection.reason === undefined ? '' : ` · ${inspection.reason}`}`
                        : inspection.bundle === false ? '该包未声明 dsh.bundle.patch，不能作为插件安装。' : inspectedSpec}
                    </span>
                  </div>
                  <div className={dshCss.cardEnd}>
                    <Button size="sm" disabled={busy} onClick={() => { setInspection(null) }}>取消</Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy || inspection.status === 'refused' || inspection.bundle === false}
                      onClick={() => { void install(inspectedSpec).finally(() => { setSearchOpen(false) }) }}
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
        </div>
      </Modal>

      <Modal
        open={pendingUninstall !== null}
        title={pendingUninstall === null ? '' : `卸载 ${pendingUninstall}？`}
        closeLabel="关闭"
        onClose={() => { setPendingUninstall(null) }}
        footer={(
          <div className={css.modalFooter}>
            <Button variant="outline" size="sm" onClick={() => { setPendingUninstall(null) }}>取消</Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                const id = pendingUninstall
                setPendingUninstall(null)
                if (id !== null) void remove(id)
              }}
            >
              卸载
            </Button>
          </div>
        )}
      >
        <p className={css.confirmText}>卸载后它提供的能力会立即消失。</p>
      </Modal>
    </div>
  )
}
