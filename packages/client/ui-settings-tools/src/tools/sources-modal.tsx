// Sources management modal — toggle built-in and custom install sources on/off
// and add/edit/remove custom ones, scoped to ONE kind (skill | mcp | provider).
//
// The backend stores all kinds together in ~/.lucky/registries.json
// behind a single registries pair. This modal reads the catalog envelope
// (sources + adapter meta), edits only its own kind's entries, and writes
// the union back — the other kinds pass through untouched. The adapter
// dropdown renders the backend's catalog so the two can't drift.

import { useEffect, useState } from 'react'
import { Badge, AdaptiveGridSkeleton, Modal, TextInput, Button, Link, Toggle, Dropdown, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import type { AdapterMeta, ManageableSource } from '@lucky/contracts/types.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { registryCatalog, setRegistries } from '@lucky/client-runtime/apis/registries.js'
import { navigateTo } from '@lucky/ui-settings/panels.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

interface Props {
  kind: 'skill' | 'mcp' | 'provider'
  open: boolean
  onClose: () => void
}

const KIND_KEY: Record<'skill' | 'mcp' | 'provider', string> = {
  skill: 'sources.kindSkill',
  mcp: 'sources.kindMcp',
  provider: 'sources.kindProvider',
}

const EMPTY_DRAFT = { id: '', name: '', baseUrl: '', adapter: '' }
const CUSTOM_ADAPTER = '__custom__'
const SOURCE_ROW_PX = 57

function msg(e: unknown): string {
  return localizedError(e)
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
  const t = useT(NS)
  const [all, setAll] = useState<ManageableSource[] | null>(null)
  const [adapters, setAdapters] = useState<AdapterMeta[]>([])
  const [error, setError] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [customAdapter, setCustomAdapter] = useState('')
  /** Id of the custom source the form is editing; null while it adds one. */
  const [editingId, setEditingId] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    setFormOpen(false)
    setDraft(EMPTY_DRAFT)
    setCustomAdapter('')
    setEditingId(null)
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
          setError(env.error ? localizedError(env.error) : t('sources.catalogLoadFailed', { status: env.status }))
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
      else setError(t('sources.saveFailed'))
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
  function submit(): void {
    // An edit keeps its row id: installed entries record it as their source.
    const id = (editingId ?? draft.id).trim()
    const name = draft.name.trim()
    const baseUrl = draft.baseUrl.trim()
    if (!id) {
      setError(t('sources.idRequired'))
      return
    }
    // registries.json is one namespace across every kind + built-ins.
    if (editingId === null && (all ?? []).some(s => s.id === id)) {
      setError(t('sources.idExists', { id }))
      return
    }
    if (!name) {
      setError(t('sources.nameRequired'))
      return
    }
    if (!selected) {
      setError(effectiveAdapter
        ? t('sources.adapterNotRegistered', { adapter: effectiveAdapter })
        : t('sources.adapterRequired'))
      return
    }
    if (selected.baseUrlRequired && !httpUrl(baseUrl)) {
      setError(t('sources.baseUrlInvalid'))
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
      adapter: effectiveAdapter,
    }
    void persist(editingId === null ? [...mine, next] : mine.map(s => (s.id === editingId ? next : s)))
    closeForm()
  }
  function editCustom(src: ManageableSource): void {
    setError(null)
    // An adapter the catalog no longer lists (its plugin was removed) opens in
    // the custom field, so the form names it instead of silently swapping in a
    // catalog default; the registered-adapter check still gates the save.
    const registered = kindAdapters.some(a => a.id === src.adapter)
    setEditingId(src.id)
    setCustomAdapter(src.adapter && !registered ? src.adapter : '')
    setDraft({
      id: src.id,
      name: src.name,
      baseUrl: src.baseUrl,
      adapter: src.adapter ? (registered ? src.adapter : CUSTOM_ADAPTER) : '',
    })
    setFormOpen(true)
  }
  function closeForm(): void {
    setEditingId(null)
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
          <span className={m('sources-title-eyebrow')}>
            {t('sources.eyebrow', { kind: t(KIND_KEY[kind]).toUpperCase() })}
          </span>
          <span className={m('sources-title-meta')}>{t('sources.title')}</span>
        </span>
      }
      hideConfirm
      onOpenChange={onClose}
    >
      <div className={m('sources-modal')}>
        <div className={m('sources-stats')}>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>{t('sources.type')}</span>
            <span className={m('sources-stat-v')}>{t(KIND_KEY[kind])}</span>
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>{t('sources.enabled')}</span>
            {loading ? (
              <Skeleton width={26} height={18} />
            ) : (
              <span className={m('sources-stat-v')}>{mine.filter(s => s.enabled).length}</span>
            )}
          </div>
          <div className={m('sources-stat-cell')}>
            <span className={m('sources-stat-k')}>{t('sources.count')}</span>
            {loading ? <Skeleton width={26} height={18} /> : <span className={m('sources-stat-v')}>{mine.length}</span>}
          </div>
        </div>

        <section className={m('sources-section')}>
          <header className={m('sources-section-head')}>
            <span>{t('sources.section')}</span>
            <span className={m('sources-section-sub')}>{t('sources.sectionSub')}</span>
            {formOpen ? null : (
              <Button
                variant="ghost"
                className={m('sources-section-add')}
                onClick={() => { setFormOpen(true) }}
                title={t('sources.addCustom')}
              >
                <Icon name="plus" size={12} /> {t('sources.addCustom')}
              </Button>
            )}
          </header>
          {formOpen ? null : (
            <>
              {loading ? <SourceRowsSkeleton /> : null}
              {mine.map(s => (
                <SourceRow
                  key={s.id}
                  src={s}
                  onToggle={() => { toggle(s) }}
                  onEdit={s.builtin ? undefined : () => { editCustom(s) }}
                  onRemove={s.builtin ? undefined : () => { removeCustom(s) }}
                />
              ))}
              {!loading && mine.length === 0 ? (
                <p className={m('sources-empty')}>{t('sources.empty')}</p>
              ) : null}
            </>
          )}

          {formOpen ? (
            <div className={m('sources-issue')}>
              <div className={m('sources-issue-head')}>
                <Icon name={editingId === null ? 'plus' : 'edit'} size={13} />
                {' '}
                {t(editingId === null ? 'sources.addCustom' : 'sources.editCustom')}
                <div className={m('sources-issue-actions')}>
                  <Button variant="outline" onClick={closeForm}>
                    {t('sources.cancel')}
                  </Button>
                  <Button variant="primary" disabled={!effectiveAdapter} onClick={submit}>
                    {t(editingId === null ? 'sources.issueSubmit' : 'sources.save')}
                  </Button>
                </div>
              </div>
              <form
                className={m('sources-issue-fields')}
                onSubmit={(e) => {
                  e.preventDefault()
                  submit()
                }}
              >
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>{t('sources.fieldId')}</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder={t('sources.idPlaceholder')}
                    disabled={editingId !== null}
                    value={draft.id}
                    onValueChange={(v) => { setDraft({ ...draft, id: v }) }}
                  />
                  {editingId !== null ? (
                    <span className={m('sources-issue-hint')}>{t('sources.idLocked')}</span>
                  ) : null}
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>{t('sources.fieldDisplayName')}</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder={t('sources.namePlaceholder')}
                    value={draft.name}
                    onValueChange={(v) => { setDraft({ ...draft, name: v }) }}
                  />
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>{t('sources.fieldBaseUrl')}</span>
                  <TextInput
                    className={m('sources-field-input')}
                    placeholder={selected?.baseUrlPlaceholder ?? 'https://…'}
                    value={draft.baseUrl}
                    onValueChange={(v) => { setDraft({ ...draft, baseUrl: v }) }}
                  />
                </label>
                <label className={m('sources-field')}>
                  <span className={m('sources-field-label')}>{t('sources.adapterLabel')}</span>
                  <Dropdown
                    variant="field"
                    block
                    value={adapterValue}
                    onValueChange={(v: string) => { setDraft({ ...draft, adapter: v }) }}
                    items={[
                      ...kindAdapters.map(a => ({ value: a.id, label: a.label, sub: a.sub })),
                      { value: CUSTOM_ADAPTER, label: t('sources.adapterCustomOption'), sub: t('sources.adapterCustomSub') },
                    ]}
                  />
                </label>
                {customMode ? (
                  <label className={m('sources-field')}>
                    <span className={m('sources-field-label')}>{t('sources.adapterIdLabel')}</span>
                    <TextInput
                      className={m('sources-field-input')}
                      placeholder={t('sources.adapterIdPlaceholder')}
                      value={customAdapter}
                      onValueChange={setCustomAdapter}
                    />
                  </label>
                ) : null}
              </form>
              <div className={m('sources-adapter-note')}>
                <span>{t('sources.adapterNote')}</span>
                <Link onClick={() => { onClose(); navigateTo('plugins') }}>
                  {t('sources.installAdapterLink')}
                </Link>
              </div>
              {selected && !selected.searchable ? (
                <p className={m('sources-issue-hint')}>{t('sources.notSearchableHint')}</p>
              ) : null}
            </div>
          ) : null}
        </section>

        {error ? <p className={m('sources-error')} role="alert">{error}</p> : null}
      </div>
    </Modal>
  )
}

/** Adaptive placeholder rows in the real `.sources-row` box, sized to the
 *  list viewport while the catalog read is in flight. */
function SourceRowsSkeleton(): React.JSX.Element {
  const t = useT(NS)
  return (
    <AdaptiveGridSkeleton
      variant="row"
      className={m('sources-skeleton')}
      itemClassName={m('sources-row')}
      rowHeight={SOURCE_ROW_PX}
      min={2}
      max={8}
      staggerMs={60}
      label={t('sources.loadingCatalog')}
      renderItem={i => (
        <div className={m('sources-row-main')}>
          <Skeleton height={13} width="42%" delay={i * 60} />
          <Skeleton height={11} width="68%" delay={i * 60 + 40} />
        </div>
      )}
    />
  )
}

/** One source row — name + tag + url on the left, the enabled toggle on the
 *  right. Custom rows edit on left-click; right-click swaps the switch slot
 *  for the delete button. Unified so builtin + custom share one row style. */
function SourceRow({
  src,
  onToggle,
  onEdit,
  onRemove,
}: {
  src: ManageableSource
  onToggle?: () => void
  onEdit?: () => void
  onRemove?: () => void
}): React.JSX.Element {
  const t = useT(NS)
  const [armed, setArmed] = useState(false)
  const editable = onEdit !== undefined
  const showDelete = armed && onRemove !== undefined
  return (
    <div
      className={m(`sources-row${src.enabled ? '' : ' is-off'}${editable ? ' is-editable' : ''}`)}
      role={editable ? 'button' : undefined}
      tabIndex={editable ? 0 : undefined}
      aria-label={editable ? t('sources.ariaEditDelete', { name: src.name }) : undefined}
      onClick={editable ? onEdit : undefined}
      onContextMenu={
        onRemove
          ? (e) => {
            e.preventDefault()
            setArmed(v => !v)
          }
          : undefined
      }
      onMouseLeave={onRemove ? () => { setArmed(false) } : undefined}
      onKeyDown={
        editable
          ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onEdit()
            }
          }
          : undefined
      }
    >
      <div className={m('sources-row-main')}>
        <span className={m('sources-row-name')}>
          {src.name}
          <Badge variant={src.builtin ? 'info' : 'neutral'}>
            {t(src.builtin ? 'sources.tagBuiltin' : 'sources.tagCustom')}
          </Badge>
        </span>
        <span className={m('sources-row-url')} title={src.baseUrl}>
          {src.baseUrl}
        </span>
      </div>
      <span
        className={m('sources-row-actions')}
        onClick={(e) => { e.stopPropagation() }}
        onKeyDown={(e) => { e.stopPropagation() }}
      >
        {showDelete ? (
          <Button
            variant="ghost"
            iconOnly
            className="list-del"
            onClick={() => { onRemove() }}
            title={t('common.delete')}
            aria-label={t('sources.removeNamed', { name: src.name })}
          >
            <Icon name="trash" size={14} />
          </Button>
        ) : onToggle ? (
          <Toggle checked={src.enabled} onCheckedChange={onToggle} label={src.name} />
        ) : null}
      </span>
    </div>
  )
}
