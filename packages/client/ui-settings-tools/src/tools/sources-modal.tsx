// Sources management modal — toggle the built-in install sources on/off
// and add/remove custom ones, scoped to ONE kind (skill | mcp | provider).
//
// The backend stores all kinds together in ~/.lucky/registries.json
// behind a single registries pair. This modal reads the catalog envelope
// (sources + adapter meta), edits only its own kind's entries, and writes
// the union back — the other kinds pass through untouched. The adapter
// dropdown renders the backend's catalog so the two can't drift.

import { useEffect, useState } from 'react'
import { Modal, TextInput, Button, Toggle, Dropdown, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import type { AdapterMeta, ManageableSource } from '@lucky/contracts/types.js'
import css from '../tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { registryCatalog, setRegistries } from '@lucky/client-runtime/apis/registries.js'
import { navigateTo } from '@lucky/ui-settings/panels.js'

const m = makeScoped(css)

interface Props {
  kind: 'skill' | 'mcp' | 'provider'
  open: boolean
  onClose: () => void
}

const KIND_LABEL: Record<'skill' | 'mcp' | 'provider', string> = { skill: 'Skill', mcp: 'MCP', provider: 'Provider' }

const EMPTY_DRAFT = { id: '', name: '', baseUrl: '', adapter: '' }
const CUSTOM_ADAPTER = '__custom__'

function msg(e: unknown): string {
  return e instanceof Error ? errorMessage(e) : String(e)
}

/** http/https only — the adapters fetch, so file:/ftp: forms are junk. */
function httpUrl(v: string): boolean {
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export function SourcesModal({ kind, open, onClose }: Props): React.JSX.Element {
  const [all, setAll] = useState<ManageableSource[] | null>(null)
  const [adapters, setAdapters] = useState<AdapterMeta[]>([])
  const [error, setError] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [customAdapter, setCustomAdapter] = useState('')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    setFormOpen(false)
    setDraft(EMPTY_DRAFT)
    setCustomAdapter('')
    void registryCatalog()
      .then((env) => {
        if (cancelled) return
        if (env.ok) {
          setAll(env.data.sources)
          setAdapters(env.data.adapters)
        } else {
          // Backend reachable but the read failed — list renders its
          // empty states instead of stale rows from a previous open.
          setAll([])
          setError(env.error ?? `读取来源目录失败（HTTP ${env.status}）`)
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setAll([])
        setError(msg(e))
      })
    return () => {
      cancelled = true
    }
  }, [open])

  // This kind's entries only — built-ins first (so the toggle list is
  // stable), then customs in insertion order.
  const mine = (all ?? []).filter(s => s.kind === kind)
  // The catalog read is the only async step; until it lands, `mine` is
  // empty, so the stats and both sections would otherwise claim there are
  // no sources at all.
  const loading = all === null && !error
  const kindAdapters = adapters.filter(a => a.kind === kind)
  const adapterValue = draft.adapter || kindAdapters[0]?.id || ''
  const customMode = adapterValue === CUSTOM_ADAPTER
  const effectiveAdapter = customMode ? customAdapter.trim() : adapterValue
  const selected = kindAdapters.find(a => a.id === effectiveAdapter)

  async function persist(nextMine: ManageableSource[]): Promise<void> {
    if (!all) return
    // Preserve the other kinds verbatim; replace this kind with `nextMine`.
    const merged = [...all.filter(s => s.kind !== kind), ...nextMine]
    setAll(merged)
    try {
      const refreshed = await setRegistries(merged)
      // The write IPC resolves failures as [] — never a real state (built-ins
      // always exist), so an empty read-back means the persist failed: keep
      // the optimistic merge and surface it.
      if (refreshed && refreshed.length > 0) setAll(refreshed)
      else setError('保存失败 — 无法连接后端或写入被拒绝')
    } catch (e) {
      setError(msg(e))
    }
  }

  function toggle(src: ManageableSource): void {
    void persist(mine.map(s => (s.id === src.id ? { ...s, enabled: !s.enabled } : s)))
  }
  function removeCustom(src: ManageableSource): void {
    void persist(mine.filter(s => s.id !== src.id))
  }
  function addCustom(): void {
    const id = draft.id.trim()
    const name = draft.name.trim()
    const baseUrl = draft.baseUrl.trim()
    if (!id) {
      setError('ID 必填')
      return
    }
    // registries.json is one namespace across every kind + built-ins.
    if ((all ?? []).some(s => s.id === id)) {
      setError(`id “${id}” 已存在`)
      return
    }
    if (!name) {
      setError('显示名必填')
      return
    }
    if (!selected) {
      setError(effectiveAdapter
        ? `适配器 “${effectiveAdapter}” 尚未注册 — 先安装提供它的插件`
        : '适配器必填')
      return
    }
    if (selected.baseUrlRequired && !httpUrl(baseUrl)) {
      setError('Base URL 必须是可解析的 http(s) 地址')
      return
    }
    const next: ManageableSource = {
      id,
      kind,
      name,
      baseUrl,
      builtin: false,
      enabled: true,
      // The picker's options are the backend's own adapter catalog, so the
      // chosen value is always one of the ids the source contract accepts.
      adapter: effectiveAdapter as ManageableSource['adapter'],
    }
    void persist([...mine, next])
    setDraft(EMPTY_DRAFT)
    setCustomAdapter('')
    setFormOpen(false)
  }
  function cancelForm(): void {
    setFormOpen(false)
    setDraft(EMPTY_DRAFT)
    setCustomAdapter('')
  }

  return (
    <Modal
      open={open}
      size="lg"
      title={
        <span className={m('sources-title')}>
          <span className={m('sources-title-eyebrow')}>REGISTRIES · {KIND_LABEL[kind].toUpperCase()}</span>
          <span className={m('sources-title-meta')}>安装来源管理</span>
        </span>
      }
      confirmLabel="完成"
      confirmVariant="primary"
      onConfirm={onClose}
      onClose={onClose}
    >
      <div className={m('sources-modal')}>
        <div className={m('sources-stats')}>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>类型</span>
            <span className={m('sources-stat-v')}>{KIND_LABEL[kind]}</span>
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>已启用</span>
            {loading ? (
              <Skeleton width={26} height={18} />
            ) : (
              <span className={m('sources-stat-v')}>{mine.filter(s => s.enabled).length}</span>
            )}
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>来源数</span>
            {loading ? <Skeleton width={26} height={18} /> : <span className={m('sources-stat-v')}>{mine.length}</span>}
          </div>
        </div>

        <section className={m('sources-section')}>
          <header className={m('sources-section-head')}>
            <span>内置来源</span>
            <span className={m('sources-section-sub')}>BUILTIN</span>
          </header>
          {loading ? <SourceRowsSkeleton /> : null}
          {mine
            .filter(s => s.builtin)
            .map(s => (
              <SourceRow key={s.id} src={s} onToggle={() => { toggle(s) }} />
            ))}
          {!loading && mine.filter(s => s.builtin).length === 0 ? (
            <p className={m('sources-empty')}>— 无内置来源 —</p>
          ) : null}
        </section>

        <section className={m('sources-section')}>
          <header className={m('sources-section-head')}>
            <span>自定义来源</span>
            <span className={m('sources-section-sub')}>CUSTOM</span>
            {formOpen ? null : (
              <button
                type="button"
                className={m('sources-section-add')}
                onClick={() => { setFormOpen(true) }}
                title="签发新来源"
              >
                <Icon name="plus" size={11} /> 签发新来源
              </button>
            )}
          </header>
          {loading ? <SourceRowsSkeleton /> : null}
          {mine
            .filter(s => !s.builtin)
            .map(s => (
              <SourceRow key={s.id} src={s} onRemove={() => { removeCustom(s) }} />
            ))}
          {!loading && mine.filter(s => !s.builtin).length === 0 ? (
            <p className={m('sources-empty')}>— 尚未添加自定义来源 —</p>
          ) : null}

          {formOpen ? (
            <div className={m('sources-issue')}>
              <div className={m('sources-issue-head')}>
                <Icon name="plus" size={13} /> 签发新来源
                <div className={m('sources-issue-actions')}>
                  <Button variant="secondary" onClick={cancelForm}>
                    取消
                  </Button>
                  <Button variant="primary" disabled={!effectiveAdapter} onClick={addCustom}>
                    签发并新增
                  </Button>
                </div>
              </div>
              <form
                className={m('sources-issue-fields')}
                onSubmit={(e) => {
                  e.preventDefault()
                  addCustom()
                }}
              >
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>ID</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder="如 my-mirror"
                    value={draft.id}
                    onChange={(v) => { setDraft({ ...draft, id: v }) }}
                  />
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>显示名</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder="如 我的镜像"
                    value={draft.name}
                    onChange={(v) => { setDraft({ ...draft, name: v }) }}
                  />
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>Base URL</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder={selected?.baseUrlPlaceholder ?? 'https://…'}
                    value={draft.baseUrl}
                    onChange={(v) => { setDraft({ ...draft, baseUrl: v }) }}
                  />
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>适配器</span>
                  <Dropdown
                    block
                    value={adapterValue}
                    onChange={(v: string) => { setDraft({ ...draft, adapter: v }) }}
                    items={[
                      ...kindAdapters.map(a => ({ value: a.id, label: a.label, sub: a.sub })),
                      { value: CUSTOM_ADAPTER, label: '自定义适配器 ID…', sub: '插件注册' },
                    ]}
                  />
                </label>
                {customMode ? (
                  <label className={m('sources-field')}>
                    <span className={m('sources-field-label')}>适配器 ID</span>
                    <TextInput
                      className={m('sources-field-input')}
                      placeholder="插件注册的 adapter id"
                      value={customAdapter}
                      onChange={setCustomAdapter}
                    />
                  </label>
                ) : null}
              </form>
              <div className={m('sources-adapter-note')}>
                <span>适配器是可执行代码，由插件注册；下拉项就是当前后端已注册的全部适配器。</span>
                <button
                  type="button"
                  className={m('sources-adapter-link')}
                  onClick={() => { onClose(); navigateTo('plugins') }}
                >
                  安装自定义适配器插件
                </button>
              </div>
              {selected && !selected.searchable ? (
                <p className={m('sources-issue-hint')}>该适配器不支持关键词搜索，仅用于解析/直装</p>
              ) : null}
            </div>
          ) : null}
        </section>

        {error ? <p className={m('sources-error')}>{error}</p> : null}
      </div>
    </Modal>
  )
}

/** One source row — name + tag + url on the left, toggle (builtin) or
 *  remove button (custom) on the right. Unified so builtin + custom share
 *  one row style instead of two near-duplicate JSX blocks. */
/** Two placeholder rows in the real `.sources-row` box, so the list keeps
 *  its height and the row anatomy while the catalog read is in flight. */
function SourceRowsSkeleton(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-label="加载来源目录"
      // Mirrors `.sources-section`'s own flex column so the placeholder rows
      // keep the list's 8px rhythm.
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {[0, 1].map(i => (
        <div key={i} className={m('sources-row')} aria-hidden>
          <div className={m('sources-row-main')}>
            <Skeleton height={13} width="42%" delay={i * 60} />
            <Skeleton height={11} width="68%" delay={i * 60 + 40} />
          </div>
        </div>
      ))}
    </div>
  )
}

function SourceRow({
  src,
  onToggle,
  onRemove,
}: {
  src: ManageableSource
  onToggle?: () => void
  onRemove?: () => void
}): React.JSX.Element {
  return (
    <div className={m(`sources-row${src.enabled ? '' : ' is-off'}`)}>
      <div className={m('sources-row-main')}>
        <span className={m('sources-row-name')}>
          {src.name}
          <span className={m(`sources-row-tag${src.builtin ? '' : ' is-custom'}`)}>
            {src.builtin ? 'BUILTIN' : 'CUSTOM'}
          </span>
        </span>
        <span className={m('sources-row-url')} title={src.baseUrl}>
          {src.baseUrl}
        </span>
      </div>
      {onToggle ? (
        <Toggle checked={src.enabled} onChange={onToggle} label="" />
      ) : (
        <button
          type="button"
          className={m('sources-row-remove')}
          onClick={onRemove}
          title="删除"
          aria-label={`删除 ${src.name}`}
        >
          <Icon name="trash" size={12} />
        </button>
      )}
    </div>
  )
}
