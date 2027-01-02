import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, EmptyState, AdaptiveGridSkeleton, LoadingIndicator, Modal, RefreshButton, TextInput } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { connectEvents } from '@lucky/client-runtime/core/api-client.js'
import { listSkills, toggleSkill, uninstallSkill, checkSkillUpdates, updateSkill, deriveSkillUpstream } from '@lucky/client-runtime/apis/skills.js'
import { useUIActions } from '@lucky/client-runtime/stores/ui-store.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { HubSearch } from './hub-search'
import { ListArtwork } from './list-artwork'
import { SkillDetailModal } from './skill-detail-modal'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay } from '@lucky/ui-settings/tools/shared.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

interface InstalledSkill {
  name: string
  description: string
  source: string
  installedAt: number
  enabled: boolean
  /** dsh-native rows arrive with `managed: false` — the API owns them
   *  outside the lucky skills dir, so uninstall and toggle both refuse. */
  managed?: boolean
  provider?: string
  /** Recorded upstream id/source — absent for hand-written or native rows. */
  upstream?: { id: string; registryId?: string }
}

const SKILL_PROMPTS = ['pdf', 'github', 'code review', 'sql', 'image', 'aws', 'figma']

export function SkillsTab({ hidden }: { hidden?: boolean }): React.JSX.Element {
  const t = useT(NS)
  const { toast } = useUIActions()
  const [skills, setSkills] = useState<InstalledSkill[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // Names currently animating out — the API call lands before the
  // animation finishes so the user sees the card leave.
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  // Names currently flipping ON/OFF — drives the 220ms toggling class
  // so a quick re-click is debounced.
  const [toggling, setToggling] = useState<Set<string>>(new Set())
  // Detail modal: name = open, null = closed. Lazy-loads on open so
  // the list panel doesn't pay for SKILL.md reads it's not showing.
  const [detailName, setDetailName] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Update availability per skill name, filled asynchronously after the list
  // renders so a slow hub never blocks the installed rows.
  const [updates, setUpdates] = useState<Record<string, boolean | undefined>>({})
  const [updateCheckErrors, setUpdateCheckErrors] = useState<Record<string, string>>({})
  const [updateCheckFailed, setUpdateCheckFailed] = useState<string | null>(null)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const checkSeq = useRef(0)
  const [updating, setUpdating] = useState<Set<string>>(new Set())
  const [updatingAll, setUpdatingAll] = useState(false)
  // True while HubSearch is showing hit rows / the direct-install card —
  // the INSTALLED list below steps aside so the results replace it, and
  // returns once the query is cleared.
  const [installOpen, setInstallOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)

  useEffect(() => {
    let cancelled = false
    void listSkills()
      .then((s) => {
        if (!cancelled) {
          const mapped = Array.isArray(s) ? s.map(x => ({ ...x, enabled: x.enabled !== false })) : []
          setSkills(mapped)
          setLoadError(null)
          refreshUpdates(mapped)
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? errorMessage(e) : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Subscribe to toggle events (another window or this one toggled a skill).
  // The backend relays the written switch over the events WS as
  // `skill.enabled-changed`; patch the row in place instead of re-reading the
  // list, so the optimistic flip is never overwritten by a stale snapshot.
  useEffect(
    () =>
      connectEvents(
        (event, payload) => {
          if (event !== 'skill.enabled-changed') return
          const { name, enabled } = (payload ?? {}) as { name?: unknown; enabled?: unknown }
          if (typeof name !== 'string' || typeof enabled !== 'boolean') return
          setSkills(prev => (prev === null ? prev : prev.map(s => (s.name === name ? { ...s, enabled } : s))))
        },
        () => {},
      ),
    [],
  )

  async function reload(options?: { forceUpdates?: boolean }): Promise<InstalledSkill[]> {
    try {
      const list = await listSkills()
      const mapped: InstalledSkill[] = Array.isArray(list) ? list.map(x => ({ ...x, enabled: x.enabled !== false })) : []
      setSkills(mapped)
      setLoadError(null)
      refreshUpdates(mapped, Boolean(options?.forceUpdates))
      return mapped
    } catch (e) {
      setLoadError(e instanceof Error ? errorMessage(e) : String(e))
      return []
    }
  }
  function refreshUpdates(list: InstalledSkill[], force = false): void {
    const names = list.filter(s => deriveSkillUpstream(s)).map(s => s.name)
    const seq = ++checkSeq.current
    setUpdateCheckFailed(null)
    setUpdateCheckErrors({})
    if (names.length === 0) {
      setUpdates({})
      setCheckingUpdates(false)
      return
    }
    setCheckingUpdates(true)
    void checkSkillUpdates(names, force)
      .then((statuses) => {
        if (seq !== checkSeq.current) return
        const next: Record<string, boolean> = {}
        const errors: Record<string, string> = {}
        for (const name of names) {
          next[name] = Boolean(statuses[name]?.updateAvailable)
          const error = statuses[name]?.error
          if (error) errors[name] = error
        }
        setUpdates(next)
        setUpdateCheckErrors(errors)
      })
      .catch((e: unknown) => {
        if (seq !== checkSeq.current) return
        setUpdates({})
        setUpdateCheckFailed(e instanceof Error ? errorMessage(e) : String(e))
      })
      .finally(() => {
        if (seq === checkSeq.current) setCheckingUpdates(false)
      })
  }
  function refreshNow(): void {
    setRefreshing(true)
    void reload({ forceUpdates: true }).finally(() => { setRefreshing(false) })
  }
  useRefreshOnActivate(() => { void reload() })

  async function performUpdate(name: string): Promise<{ ok: boolean; error?: string }> {
    setUpdating(prev => new Set(prev).add(name))
    try {
      const r = await updateSkill(name)
      if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` }
      setUpdates(prev => ({ ...prev, [name]: false }))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? errorMessage(e) : String(e) }
    } finally {
      setUpdating((prev) => {
        const next = new Set(prev)
        next.delete(name)
        return next
      })
    }
  }
  async function update(name: string): Promise<void> {
    if (updatingAll || updating.has(name)) return
    const result = await performUpdate(name)
    if (!result.ok) {
      toast(t('hub.updateFailed', { message: result.error ?? '' }), 4000)
      return
    }
    toast(t('hub.updatedToast', { name }), 2600, undefined, 'success')
    await reload()
  }
  async function updateAll(): Promise<void> {
    if (updatingAll) return
    const names = (skills ?? []).filter(s => updates[s.name]).map(s => s.name)
    if (names.length === 0) return
    setUpdatingAll(true)
    let ok = 0
    let failed = 0
    try {
      for (const name of names) {
        const result = await performUpdate(name)
        if (result.ok) ok += 1
        else failed += 1
      }
      if (failed === 0) toast(t('skills.updatedAllToast', { count: ok }), 2600, undefined, 'success')
      else toast(t('skills.updateAllFailed', { ok, failed }), 4000)
      await reload()
    } finally {
      setUpdatingAll(false)
    }
  }

  async function toggle(name: string, enabled: boolean): Promise<void> {
    setToggling(prev => new Set(prev).add(name))
    // Optimistic local update — the card flips immediately; the bus
    // event from the backend reconciles any drift if the POST fails
    // (revert handled in the catch below).
    setSkills(prev => (prev ?? []).map(s => (s.name === name ? { ...s, enabled } : s)))
    try {
      const r = await toggleSkill(name, enabled)
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
    } catch (e) {
      setSkills(prev => (prev ?? []).map(s => (s.name === name ? { ...s, enabled: !enabled } : s)))
      toast(t('common.toggleFailed', { message: e instanceof Error ? errorMessage(e) : String(e) }), 4000)
    } finally {
      // Animation duration — match the 220 ms CSS so the is-toggling
      // class outlives the visible transition.
      window.setTimeout(() => {
        setToggling((prev) => {
          const next = new Set(prev)
          next.delete(name)
          return next
        })
      }, 220)
    }
  }

  function uninstall(name: string): void {
    if (removing.has(name)) return
    setRemoving(prev => new Set(prev).add(name))
    window.setTimeout(() => {
      void uninstallSkill(name)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
          await reload()
        })
        .catch((e: unknown) => { toast(e instanceof Error ? errorMessage(e) : String(e)) })
        .finally(() => {
          setRemoving((prev) => {
            const next = new Set(prev)
            next.delete(name)
            return next
          })
        })
    }, 280)
  }

  // Hub ids look like "owner/repo/slug"; a recorded upstream id (or the
  // legacy synthesized `${source}/${name}`) matches a search hit exactly,
  // while `${source}/${name}` stays the plain fallback.
  const installedKeys = useMemo(
    () => new Set((skills ?? []).flatMap((s) => {
      const upstream = deriveSkillUpstream(s)
      return [...(upstream ? [upstream.id] : []), `${s.source}/${s.name}`]
    })),
    [skills],
  )
  const installedSkillRefs = useMemo(
    () => (skills ?? []).map((s) => {
      const upstream = deriveSkillUpstream(s)
      return {
        name: s.name,
        source: s.source,
        ...(upstream ? { upstream } : {}),
      }
    }),
    [skills],
  )
  const visibleSkills = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    const rows = skills ?? []
    return q === '' ? rows : rows.filter(s => `${s.name} ${s.description} ${s.source}`.toLowerCase().includes(q))
  }, [skills, deferredFilter])
  const updateCount = (skills ?? []).filter(s => updates[s.name]).length
  const updateErrorCount = Object.keys(updateCheckErrors).length
  const updateErrorText = updateCheckFailed
    ?? Object.entries(updateCheckErrors).map(([name, err]) => `${name}: ${err}`).join('; ')

  return (
    // No wrapping Card — the panel IS the page: dsh-style header row
    // (title left, actions right) above a flat hit-list on the canvas.
    <section className="panel-page panel-page--list" hidden={hidden}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('skills.pageTitle')}</h3>
          <span className="panel-page-sub">{t('skills.subtitle')}</span>
        </div>
        <div className="panel-page-actions">
          <TextInput
            className={m('skills-filter')}
            size="sm"
            clearable
            value={filter}
            onValueChange={setFilter}
            placeholder={t('skills.filterPlaceholder')}
          />
          <span className={m('skills-stat')}>
            <span className={m('skills-stat-dot')} aria-hidden />
            <span className={m('skills-stat-num')}>{(skills ?? []).length}</span>
            <span className={m('skills-stat-label')}>{t('skills.installedLabel')}</span>
          </span>
          <RefreshButton
            label={t('common.refresh')}
            busyLabel={t('common.refreshing')}
            busy={refreshing}
            onClick={refreshNow}
          />
          <Button variant="primary" onClick={() => { setInstallOpen(true) }}>
            <Icon name="plus" size={12} /> {t('common.install')}
          </Button>
        </div>
      </header>

      <div className="skills-installed">
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">{t('skills.installedEyebrow')}</span>
          <span className="skills-zone-meta">
            {skills === null
              ? (
                <span className="ui-loading-inline">
                  <LoadingIndicator />
                  {t('common.loading')}
                </span>
              )
              : t('skills.countOfTotal', { visible: visibleSkills.length, total: skills.length })}
          </span>
          {checkingUpdates ? (
            <span role="status">
              <Badge variant="neutral">
                <span className="ui-loading-dots" aria-hidden="true"><i /><i /><i /></span>
                {t('skills.checkingUpdates')}
              </Badge>
            </span>
          ) : null}
          {!checkingUpdates && updateCount > 0 ? (
            <span role="status">
              <Badge variant="info">{t('skills.updatesAvailable', { count: updateCount })}</Badge>
            </span>
          ) : null}
          {updateErrorText ? (
            <span role="status" title={updateErrorText}>
              <Badge variant="neutral">
                {updateCheckFailed
                  ? t('skills.updateCheckFailedShort')
                  : t('skills.updateCheckFailedCount', { count: updateErrorCount })}
              </Badge>
            </span>
          ) : null}
          {skills !== null && skills.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              disabled={updateCount === 0 || updatingAll || updating.size > 0 || removing.size > 0}
              onClick={() => { void updateAll() }}
              title={t('skills.updateAll')}
              aria-label={t('skills.updateAll')}
            >
              <span className={m(`skills-update-glyph${updatingAll ? ' is-updating' : ''}`)} aria-hidden="true">
                <Icon name="download" size={14} />
              </span>
            </Button>
          ) : null}
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title={t('common.loadFailed')}
            hint={loadError}
            action={{ label: t('common.retry'), onClick: () => void reload() }}
          />
        ) : skills === null ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={2}
            onSkip={() => { setSkills([]) }}
            skipHint={t('common.skipLoading')}
          />
        ) : skills.length === 0 ? (
          <EmptyState
            variant="empty"
            title={t('skills.emptyTitle')}
            hint={t('skills.emptyHint')}
          />
        ) : visibleSkills.length === 0 ? (
          <EmptyState variant="empty" title={t('skills.noMatchTitle')} hint={t('common.clearFilterHint')} />
        ) : (
          <div className="hit-list">
            {visibleSkills.map((s, i) => (
              <InstalledCard
                key={s.name}
                skill={s}
                updateAvailable={Boolean(updates[s.name])}
                updating={updating.has(s.name)}
                allBusy={updatingAll}
                onUpdate={() => { void update(s.name) }}
                onUninstall={() => { uninstall(s.name) }}
                onView={() => { setDetailName(s.name) }}
                onToggle={() => void toggle(s.name, !s.enabled)}
                toggling={toggling.has(s.name)}
                removing={removing.has(s.name)}
                delay={i}
              />
            ))}
          </div>
        )}
      </div>
      <Modal
        open={installOpen}
        title={t('skills.installTitle')}
        size="lg"
        shellClassName={m('install-modal')}
        hideConfirm
        onOpenChange={() => { setInstallOpen(false) }}
        onConfirm={() => { setInstallOpen(false) }}
      >
        <HubSearch
          kind="skill"
          installedKeys={installedKeys}
          installedSkills={installedSkillRefs}
          onInstalled={() => {
            void reload()
            setInstallOpen(false)
          }}
          onUpdated={() => { void reload() }}
          placeholder={t('skills.searchPlaceholder')}
          prompts={SKILL_PROMPTS}
        />
      </Modal>
      <SkillDetailModal name={detailName} onClose={() => { setDetailName(null) }} />
    </section>
  )
}

function InstalledCard({
  skill,
  updateAvailable,
  updating,
  allBusy,
  onUpdate,
  onUninstall,
  onView,
  onToggle,
  toggling,
  removing,
  delay,
}: {
  skill: InstalledSkill
  updateAvailable: boolean
  updating: boolean
  allBusy: boolean
  onUpdate: () => void
  onUninstall: () => void
  onView: () => void
  onToggle: () => void
  toggling: boolean
  removing: boolean
  delay: number
}): React.JSX.Element {
  const t = useT(NS)
  // installedAt is read from the per-skill `.skill-source.json` sidecar.
  // Guard against `undefined` (an older backend that didn't write the
  // sidecar) so the card never renders "NaN-NaN-NaN".
  const ts = typeof skill.installedAt === 'number' && Number.isFinite(skill.installedAt) ? skill.installedAt : null
  const dateStr = ts ? new Date(ts).toISOString().slice(0, 10) : '—'
  // The card body flips enabled (is-on ↔ is-off drives the dim) and
  // right-click opens the detail modal. dsh-native rows are read-only —
  // the API refuses uninstall and toggle for them — so they keep the
  // right-click view alone.
  const readOnly = skill.managed === false
  const cardClass = [
    'hit-card',
    readOnly ? '' : 'is-clickable',
    skill.enabled ? '' : 'is-off',
    removing ? 'is-removing' : '',
    toggling ? 'is-toggling' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div
      role={readOnly ? undefined : 'button'}
      tabIndex={readOnly ? undefined : 0}
      className={cardClass}
      style={{ '--row-delay': rowDelay(delay) } as React.CSSProperties}
      onClick={readOnly ? undefined : onToggle}
      onContextMenu={(e) => {
        e.preventDefault()
        onView()
      }}
      onKeyDown={
        readOnly
          ? undefined
          : (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onToggle()
            }
          }
      }
      aria-label={
        readOnly
          ? t('skills.ariaReadOnly', { name: skill.name })
          : skill.enabled
            ? t('skills.ariaDisable', { name: skill.name })
            : t('skills.ariaEnable', { name: skill.name })
      }
    >
      <span className="hit-card-icon hit-card-icon--artwork" aria-hidden>
        <ListArtwork kind="skill" />
      </span>
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{skill.name}</span>
          <span className="reg-card-right-hint" aria-hidden>
            <Icon name="mouse-right" />
          </span>
          <span className="hit-card-byline" title={skill.source}>
            {skill.source}
          </span>
        </div>
        <div className="hit-card-desc">{skill.description || t('common.noDescription')}</div>
        <div className="hit-card-tags">
          <Badge variant={skill.enabled ? 'outline-success' : 'outline'} className={m('hit-card-status')}>
            {skill.enabled ? (<><Icon name="check" size={12} /> {t('common.enabled')}</>) : t('common.disabled')}
          </Badge>
          {readOnly ? (
            <Badge variant="outline" title={t('skills.readOnlySource', { source: skill.provider ?? skill.source })}>
              {t('common.readOnly')}
            </Badge>
          ) : null}
        </div>
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source">{t('skills.installedOn', { date: dateStr })}</span>
        {readOnly ? null : updateAvailable ? (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            disabled={removing || allBusy || updating}
            onClick={(e) => {
              e.stopPropagation()
              onUpdate()
            }}
            title={t('skills.updateNamed', { name: skill.name })}
            aria-label={t('skills.updateNamed', { name: skill.name })}
          >
            <span className={m(`skills-update-glyph${updating ? ' is-updating' : ''}`)} aria-hidden="true">
              <Icon name="download" size={14} />
            </span>
          </Button>
        ) : null}
        {readOnly ? null : (
          <Button
            variant="ghost"
            iconOnly
            className="list-del"
            onClick={(e) => {
              e.stopPropagation()
              onUninstall()
            }}
            title={t('common.uninstall')}
            aria-label={t('common.uninstallNamed', { name: skill.name })}
          >
            <Icon name="trash" size={14} />
          </Button>
        )}
      </div>
    </div>
  )
}
