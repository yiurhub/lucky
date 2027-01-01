// Sources management modal — toggle built-in and custom install sources on/off
// and add/edit/remove custom ones, scoped to ONE kind (skill | mcp | provider).
//
// The backend stores all kinds together in ~/.lucky/registries.json
// behind a single registries pair. This modal reads the catalog envelope
// (sources + adapter meta), edits only its own kind's entries, and writes
// the union back — the other kinds pass through untouched. The adapter
// dropdown renders the backend's catalog so the two can't drift.

import { useEffect, useState } from 'react'
import { Badge, Modal, TextInput, Button, Link, Toggle, Dropdown, Skeleton } from '@lucky/ui-primitives'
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

/** One source row — name + tag + url on the left, toggle (builtin) or
 *  remove button (custom) on the right. Unified so builtin + custom share
 *  one row style instead of two near-duplicate JSX blocks. */
/** Two placeholder rows in the real `.sources-row` box, so the list keeps
 *  its height and the row anatomy while the catalog read is in flight. */
function SourceRowsSkeleton(): React.JSX.Element {
  const t = useT(NS)
  return (
    <div
      role="status"
      aria-label={t('sources.loadingCatalog')}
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

/** One source row — name + tag + url on the left, the enabled toggle and, for
 *  custom sources, the edit/remove actions on the right. Unified so builtin +
 *  custom share one row style instead of two near-duplicate JSX blocks. */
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
  return (
    <div className={m(`sources-row${src.enabled ? '' : ' is-off'}`)}>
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
      <span className={m('sources-row-actions')}>
        {onToggle ? (
          <Toggle checked={src.enabled} onCheckedChange={onToggle} label={src.name} />
        ) : null}
        {onEdit ? (
          <Button
            variant="ghost"
            iconOnly
            onClick={onEdit}
            title={t('sources.editCustom')}
            aria-label={t('sources.editNamed', { name: src.name })}
          >
            <Icon name="edit" size={14} />
          </Button>
        ) : null}
        {onRemove ? (
          <Button
            variant="ghost"
            iconOnly
            className="list-del"
            onClick={onRemove}
            title={t('common.delete')}
            aria-label={t('sources.removeNamed', { name: src.name })}
          >
            <Icon name="trash" size={14} />
          </Button>
        ) : null}
      </span>
    </div>
  )
}
