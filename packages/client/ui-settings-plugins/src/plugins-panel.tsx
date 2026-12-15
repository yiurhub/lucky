// 插件 — 只列 lucky 自己的插件：已安装的 lucky-agent 插件与 lucky 内置插件。
// 页面、卡片、标签、开关和添加插件弹窗都直接使用 dsh 的
// PluginManagerPage CSS 模块与 dsh UI primitives（与 dsh 的安装向导同一套
// 结构与类名），不另造弹窗样式；列表数据来自 lucky 的插件路由。

import { useCallback, useEffect, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import {
  Button,
  IconCheckCircleFillRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineMedium,
  IconCloseOutlineMedium,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  Modal,
  PluginArtworkDefault,
  StateDot,
  Switch,
  Tag,
  TerminalBlock,
  type TerminalBlockLabels,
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

type InstallPhase = 'spec' | 'running' | 'done' | 'failed'

const TERMINAL_LABELS: TerminalBlockLabels = {
  commandLine: line => `第 ${line} 行命令`,
  signal: signal => `信号 ${signal}`,
  exitCode: code => `退出码 ${code}`,
  noExitCode: '无退出码',
  running: '安装中',
  failed: '失败',
  done: '完成',
  copy: '复制',
  copied: '已复制',
  noOutput: '没有输出',
  collapseAria: '收起输出',
  collapse: '收起',
  expandAria: hidden => `展开隐藏的 ${hidden} 行`,
  expand: hidden => `展开 ${hidden} 行`,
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

function SubjectBlock({
  spec,
  name,
  version,
  description,
}: {
  spec: string
  name?: string
  version?: string
  description?: string
}): React.JSX.Element {
  return (
    <div className={dshCss.subject} data-install-subject={spec}>
      <p className={dshCss.subjectName}>{name ?? spec}</p>
      {description === undefined || description === '' ? null : <p className={dshCss.subjectDesc}>{description}</p>}
      {version === undefined ? null : <p className={dshCss.subjectMeta}>版本 {version}</p>}
      <p className={dshCss.subjectSpec}>{spec}</p>
    </div>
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
  const [modalOpen, setModalOpen] = useState(false)
  const [phase, setPhase] = useState<InstallPhase>('spec')
  const [detailsOpen, setDetailsOpen] = useState(false)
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

  const openModal = (): void => {
    setInspection(null)
    setInspectedSpec('')
    setHits(null)
    setQuery('')
    setError('')
    setOutput('')
    setBuilds([])
    setDetailsOpen(false)
    setPhase('spec')
    setModalOpen(true)
  }

  const closeModal = (): void => {
    setModalOpen(false)
    setPhase('spec')
    setInspection(null)
    setInspectedSpec('')
    setHits(null)
    setQuery('')
    setError('')
    setOutput('')
    setDetailsOpen(false)
  }

  const inspect = async (value: string): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const body = await restGet<{ inspection?: Inspection; error?: string }>(
        `/api/v1/plugins/inspect?spec=${encodeURIComponent(value)}`,
      )
      if (body === null) throw new Error('检查失败')
      if (body.error !== undefined) throw new Error(body.error)
      setInspectedSpec(value)
      setInspection(body.inspection ?? null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const discover = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const body = await restGet<{ plugins?: SearchRow[]; error?: string }>(
        `/api/v1/plugins/search?q=${encodeURIComponent(query)}`,
      )
      if (body === null) throw new Error('搜索失败')
      if (body.error !== undefined) throw new Error(body.error)
      setHits(Array.isArray(body.plugins) ? body.plugins : [])
      setInspection(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const submitSpec = async (): Promise<void> => {
    const value = query.trim()
    if (value === '' || busy) return
    if (isDirectSpec(value)) await inspect(value)
    else await discover()
  }

  const install = async (value: string): Promise<void> => {
    const requestId = randomUUID()
    requestRef.current = requestId
    setBusy(true)
    setError('')
    setOutput('')
    setBuilds([])
    setDetailsOpen(false)
    setInstallState('installing')
    setPhase('running')
    try {
      const res = await restWrite<InstallResult>('POST', '/api/v1/plugins/install', { spec: value, requestId })
      if (!res.ok) {
        setError(res.error ?? '安装失败')
        setPhase('failed')
        return
      }
      setOutput(prev => (prev === '' ? (res.data.output ?? '') : prev))
      const pending = res.data.pendingBuilds ?? []
      setBuilds(pending)
      setPhase(pending.length > 0 ? 'failed' : 'done')
      await refresh()
    } catch (e) {
      setError(errorText(e))
      setPhase('failed')
    } finally {
      setBusy(false)
      setInstallState('')
    }
  }

  const allowBuilds = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const res = await restWrite<BuildsResult>('POST', '/api/v1/plugins/allow-builds', { names: builds })
      if (!res.ok) {
        setError(res.error ?? '安装失败')
        setPhase('failed')
        return
      }
      setOutput(prev => (res.data.output === undefined || res.data.output === '' ? prev : res.data.output))
      const pending = res.data.pendingBuilds ?? []
      setBuilds(pending)
      setPhase(pending.length > 0 ? 'failed' : 'done')
      await refresh()
    } catch (e) {
      setError(errorText(e))
      setPhase('failed')
    } finally {
      setBusy(false)
    }
  }

  const select = (id: string, enabled: boolean): Promise<void> => run(async () => {
    const res = await restWrite<{ enabled?: boolean; error?: string }>('POST', '/api/v1/plugins/select', { id, enabled })
    if (!res.ok) throw new Error(res.error)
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

  const builtinIds = new Set(builtins.map(row => row.id))
  const builtinRows: BuiltinPlugin[] = [
    ...builtins,
    ...clientBuiltins.filter(row => !builtinIds.has(row.id)),
  ]
  const directSpec = isDirectSpec(query.trim())
  const accepted = inspection?.status === 'accepted'
  const installProblem = inspection?.status === 'refused'
    ? `问题：${inspection.problem ?? ''}${inspection.reason === undefined ? '' : ` · ${inspection.reason}`}`
    : inspection?.bundle === false
      ? '该包未声明 dsh.bundle.patch，不能作为插件安装。'
      : null
  const wizardHeading = phase === 'running' ? '正在安装' : phase === 'done' ? '安装完成' : '安装失败'

  const subject = inspectedSpec === ''
    ? null
    : (
      <SubjectBlock
        spec={inspectedSpec}
        name={inspection?.name}
        version={inspection?.version}
        description={inspection?.description}
      />
    )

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
            onClick={openModal}
          >
            添加插件
          </Button>
        </div>
      </header>

      {builds.length === 0 ? null : (
        <section className={dshCss.approval} role="group" aria-label="安装脚本需要许可">
          <h3 className={dshCss.approvalTitle}>安装脚本需要许可</h3>
          <p className={dshCss.approvalText}>这些包包含安装脚本，pnpm 尚未执行。</p>
          <ul className={dshCss.approvalList}>
            {builds.map(name => <li key={name}><code>{name}</code></li>)}
          </ul>
          <p className={dshCss.approvalCaution}>
            允许后，脚本会以你的权限在这里运行，许可会保存在当前 profile。只允许你信任的包。
          </p>
          <Button variant="primary" className={dshCss.wide} disabled={busy} onClick={() => void allowBuilds()}>
            允许这些脚本并重试
          </Button>
        </section>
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
        <p className={dshCss.status} role="alert">
          <IconWarningOutlineRegular size={14} />
          <span>{error}</span>
        </p>
      )}
      {output === '' ? null : <pre className={dshCss.installLocation}>{output}</pre>}

      {phase === 'spec' && accepted ? (
        <Modal
          open={modalOpen}
          title="安装插件"
          closeLabel="关闭"
          className={dshCss.installDialog}
          onClose={closeModal}
          footer={(
            <>
              <Button variant="outline" onClick={() => { setInspection(null) }}>返回</Button>
              <Button
                variant="primary"
                disabled={busy || inspection.bundle === false}
                onClick={() => { void install(inspectedSpec) }}
              >
                安装
              </Button>
            </>
          )}
        >
          <div className={dshCss.installBody} data-install-phase="idle">
            {subject}
            {installProblem === null ? null : <p className={dshCss.inputError} role="alert">{installProblem}</p>}
          </div>
        </Modal>
      ) : null}

      <Modal
        open={modalOpen && phase === 'spec' && !accepted}
        title="添加插件"
        closeLabel="关闭"
        description="从 npm 搜索 lucky-agent 插件，或输入本地目录 / git URL / tarball。"
        className={dshCss.installDialog}
        contentClassName={dshCss.installContent}
        onClose={closeModal}
        footer={(
          <div className={dshCss.installFooter}>
            <p className={dshCss.installSafety} role="note">
              <IconWarningOutlineRegular size={14} aria-hidden="true" />
              <span className={dshCss.installSafetyText}>
                <span>只安装你信任的插件；安装会以你的权限运行。</span>
                <span>host 面需声明 dsh.bundle.patch。</span>
              </span>
            </p>
            <Button
              variant="primary"
              className={dshCss.wide}
              disabled={busy || query.trim() === ''}
              aria-busy={busy}
              onClick={() => { void submitSpec() }}
            >
              {directSpec ? '检查' : '搜索'}
            </Button>
          </div>
        )}
      >
        <div className={dshCss.installBody}>
          <div className={dshCss.installField}>
            <input
              type="text"
              autoFocus
              value={query}
              placeholder="搜索 npm 上的 lucky-agent 包，或输入本地目录 / git URL / tarball"
              disabled={busy}
              aria-label="插件来源"
              onChange={(event) => { setQuery(event.currentTarget.value) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && query.trim() !== '' && !busy) void submitSpec()
              }}
            />
          </div>
          {error === '' ? null : <p className={dshCss.inputError} role="alert">{error}</p>}
          {installProblem === null ? null : <p className={dshCss.inputError} role="alert">{installProblem}</p>}

          {directSpec && query.trim() !== '' ? (
            <div className={dshCss.guide} data-install-guide>
              <ol className={dshCss.guideList}>
                <li className={dshCss.guideItem}>
                  <div className={dshCss.guideMain}>
                    <span className={dshCss.guideTitle}>安装来源</span>
                    <span className={dshCss.guideExample}>{query.trim()}</span>
                  </div>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { void inspect(query.trim()) }}>
                    检查
                  </Button>
                </li>
              </ol>
            </div>
          ) : null}

          {hits === null ? null : hits.length === 0 ? (
            <p className={dshCss.installLocation}>没有找到带 lucky-agent 的包。</p>
          ) : (
            <div className={dshCss.guide} data-install-guide>
              <ol className={dshCss.guideList}>
                {hits.map(hit => (
                  <li key={hit.id} className={dshCss.guideItem}>
                    <div className={dshCss.guideMain}>
                      <span className={dshCss.guideTitle}>
                        {hit.id}
                        <span className={dshCss.guideExampleLabel}> · v{hit.version}</span>
                      </span>
                      {hit.description === undefined ? null : (
                        <span className={dshCss.guideExample}>{hit.description}</span>
                      )}
                    </div>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => { void inspect(hit.id) }}>
                      检查
                    </Button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={modalOpen && phase !== 'spec'}
        title={wizardHeading}
        headless
        className={dshCss.installDialog}
        onClose={closeModal}
      >
        <div className={dshCss.wizard} data-install-phase={phase}>
          <div className={dshCss.wizardHead}>
            {phase === 'done' ? <span /> : (
              <button
                type="button"
                className={dshCss.wizardBack}
                disabled={phase === 'running'}
                onClick={() => { setPhase('spec'); setInspection(null); setOutput(''); setBuilds([]); setError('') }}
              >
                <IconChevronLeftOutlineMedium aria-hidden="true" />
                <span>编辑</span>
              </button>
            )}
            <button type="button" className={dshCss.wizardClose} aria-label="关闭" onClick={closeModal}>
              <IconCloseOutlineMedium size={14} />
            </button>
          </div>
          <div className={dshCss.wizardScroll}>
            <div className={dshCss.wizardHero}>
              <span
                className={dshCss.wizardIcon}
                data-state={phase === 'running' ? 'ongoing' : phase === 'done' ? 'done' : 'error'}
                aria-hidden="true"
              >
                {phase === 'running'
                  ? <StateDot state="ongoing" size={28} />
                  : phase === 'done'
                    ? <IconCheckCircleFillRegular size={28} />
                    : <IconWarningOutlineRegular size={28} />}
              </span>
              <h2 className={dshCss.wizardTitle} role={phase === 'failed' ? 'alert' : 'status'}>{wizardHeading}</h2>
              {phase === 'failed' && error !== '' ? <p className={dshCss.wizardSub}>{error}</p> : null}
              {phase === 'running' ? (
                <p className={dshCss.wizardSub}>{installState === 'installing' ? '正在执行 pnpm…' : '正在应用变更…'}</p>
              ) : null}
              {phase === 'done' ? <p className={dshCss.wizardSub}>插件已安装并启用。</p> : null}
            </div>

            {subject}

            {phase === 'failed' && builds.length > 0 ? (
              <section className={dshCss.approval} role="group" aria-label="安装脚本需要许可" data-install-approval>
                <h3 className={dshCss.approvalTitle}>安装脚本需要许可</h3>
                <p className={dshCss.approvalText}>这些包包含安装脚本，pnpm 尚未执行。</p>
                <ul className={dshCss.approvalList}>
                  {builds.map(name => <li key={name}><code>{name}</code></li>)}
                </ul>
                <p className={dshCss.approvalCaution}>
                  允许后，脚本会以你的权限在这里运行，许可会保存在当前 profile。只允许你信任的包。
                </p>
                <Button variant="primary" className={dshCss.wide} disabled={busy} onClick={() => void allowBuilds()}>
                  允许这些脚本并重试
                </Button>
              </section>
            ) : null}

            <div className={dshCss.wizardFoot}>
              <button
                type="button"
                className={dshCss.detailsToggle}
                aria-expanded={detailsOpen}
                onClick={() => { setDetailsOpen(open => !open) }}
              >
                <span>{detailsOpen ? '隐藏详情' : '查看详情'}</span>
                <IconChevronDownOutlineRegular className={dshCss.detailsChevron} aria-hidden="true" />
              </button>
              {phase === 'failed' && builds.length === 0 && inspectedSpec !== '' ? (
                <Button
                  variant="primary"
                  size="sm"
                  className={dshCss.footAction}
                  disabled={busy}
                  onClick={() => { void install(inspectedSpec) }}
                >
                  重试
                </Button>
              ) : null}
            </div>

            {detailsOpen ? (
              <div className={dshCss.detailsBody}>
                <div className={dshCss.run}>
                  <TerminalBlock
                    command={`pnpm add ${inspectedSpec}`}
                    output={output}
                    running={phase === 'running'}
                    exitCode={phase === 'running' ? undefined : phase === 'done' ? 0 : 1}
                    maxLines={12}
                    labels={TERMINAL_LABELS}
                    className={dshCss.terminal}
                  />
                </div>
              </div>
            ) : null}
          </div>
          {phase === 'done'
            ? (
              <Button variant="primary" className={dshCss.wide} onClick={closeModal}>
                关闭
              </Button>
            )
            : null}
        </div>
      </Modal>

      <Modal
        open={pendingUninstall !== null}
        title={pendingUninstall === null ? '' : `卸载 ${pendingUninstall}？`}
        closeLabel="关闭"
        description="卸载后它提供的能力会立即消失。"
        onClose={() => { setPendingUninstall(null) }}
        footer={(
          <>
            <Button variant="outline" onClick={() => { setPendingUninstall(null) }}>取消</Button>
            <Button
              variant="primary"
              className={dshCss.dangerButton}
              onClick={() => {
                const id = pendingUninstall
                setPendingUninstall(null)
                if (id !== null) void remove(id)
              }}
            >
              卸载
            </Button>
          </>
        )}
      />
    </div>
  )
}
