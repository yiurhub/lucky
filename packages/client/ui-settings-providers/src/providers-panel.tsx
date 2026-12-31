import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
// Providers panel — manage LLM providers + TTS engines in one surface.
//
// `source: 'default'` entries are read-only (edit/delete hidden); `source:
// 'local'` entries are full CRUD. Data comes from the providers RPC (the dsh
// provider seam, plus dsh adapter-shipped routes like deepseek-official).
//
// Card follows cc-switch's horizontal row layout: brand icon tile on the left,
// name + URL line in the middle, hover-revealed delete on the right (clicking
// the card opens edit), per-model default pills underneath. The card that
// currently holds the default model gets a blue highlight.

import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import type { ProviderMeta } from '@lucky/settings'
import { EmptyState, Button, RefreshButton, AdaptiveGridSkeleton, Modal, SearchInput, LoadingIndicator } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Icon } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { HubSearch, type CatalogHit } from '@lucky/ui-settings-tools/tools/hub-search.js'
import { PROVIDER_ROW_PX, ROW_STAGGER_MS, hostOf, rowDelay } from '@lucky/ui-settings/tools/shared.js'
import { ProviderAddModal } from './providers/provider-add-modal'
import { UsageFooter } from './providers/usage-footer'
import { UsageScriptModal } from './providers/usage-script-modal'
import { useUsageConfig } from './providers/usage-query'
import css from './providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import {
  listProviders,
  removeProvider,
  setDefaultProvider,
} from '@lucky/client-runtime/apis/providers.js'
import { ttsEngines, updateTtsEngine } from '@lucky/client-runtime/apis/tts.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './providers/locales.js'

const sc = makeScoped(css)

/** List-action failures stay on a toast — a rejected rename/default must not
 *  replace the whole provider list with an error page. */
function toastError(text: string): void {
  bus.emit('ui:toast', { text, durationMs: 5000 })
}

interface ProviderModel {
  id: string
  name: string
  input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[]
  output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[]
  contextWindow?: number
  maxTokens?: number
  url?: string
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

/** The capability groups a provider's models are listed under. A model belongs
 *  to exactly one — the first kind it declares, most specific first. `chat` is
 *  the only group whose rows a turn can bind. */
const MODEL_KINDS = [
  { key: 'chat', labelKey: 'kind.chat' },
  { key: 'tts', labelKey: 'kind.tts' },
  { key: 'image', labelKey: 'kind.image' },
  { key: 'video', labelKey: 'kind.video' },
  { key: 'audio', labelKey: 'kind.audio' },
  { key: 'embedding', labelKey: 'kind.embedding' },
] as const

type ModelKind = (typeof MODEL_KINDS)[number]['key']

function kindOf(m: ProviderModel): ModelKind {
  const kinds = m.output ?? m.input
  if (kinds.includes('text')) return 'chat'
  if (m.input.includes('tts')) return 'tts'
  if (m.input.includes('image') || kinds.includes('image')) return 'image'
  if (kinds.includes('video')) return 'video'
  if (m.input.includes('audio')) return 'audio'
  return 'embedding'
}
interface ProviderRow {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  iconUrl?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  meta?: ProviderMeta
  source: 'local' | 'default'
  models: ProviderModel[]
}

export function ProvidersPanel(): React.JSX.Element {
  const t = useT(NS)
  // Warm the shared provider-usage configuration cache for the modal/footers.
  const usageConfig = useUsageConfig()
  const usageTitle = usageConfig?.strings['usageScript.title'] ?? ''
  const [rows, setRows] = useState<ProviderRow[] | null>(null)
  // The live "provider/modelId" default — drives the DEFAULT badge on the
  // card that currently holds it. Seeded from the list response and updated
  // optimistically from setDefault's returned primary so the click has
  // immediate feedback instead of looking like a no-op.
  const [defaultModel, setDefaultModel] = useState('')
  // The global speech engine (`config.defaults.tts.primary`): the speech group
  // marks it the way the chat group marks the default model, and clicking a
  // speech row sets it — the same one-pick-per-capability rule.
  const [activeTts, setActiveTts] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // Modal state: null = closed; otherwise an opening reason drives initial seed.
  const [showAdd, setShowAdd] = useState(false)
  const [catalogPick, setCatalogPick] = useState<CatalogHit | null>(null)
  const [editing, setEditing] = useState<ProviderRow | null>(null)
  // The provider whose usage-query panel is open (cc-switch opens it per row).
  const [usageFor, setUsageFor] = useState<ProviderRow | null>(null)
  // Names currently in fade-out animation — matches the skills / mcp tab pattern.
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  // True while HubSearch is showing catalog hit rows — the CONFIGURED
  // list below steps aside so the results replace it, and returns once
  // the query is cleared.
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)

  const fetchRows = async (): Promise<void> => {
    try {
      const [{ providers, defaultModel: dm }, engines] = await Promise.all([
        listProviders(),
        ttsEngines().catch(() => null),
      ])
      setRows(providers)
      setDefaultModel(dm)
      setActiveTts(engines?.active ?? '')
      setLoadError(null)
    } catch (e) {
      if (rows === null) setLoadError(localizedError(e))
    }
  }
  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await fetchRows()
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void fetchRows()
  }, [])
  useRefreshOnActivate(() => { void fetchRows() })

  function remove(id: string): void {
    if (removing.has(id)) return
    setRemoving(prev => new Set(prev).add(id))
    window.setTimeout(() => {
      void removeProvider(id)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
          await fetchRows()
        })
        .catch((e: unknown) => { toastError(t('toast.deleteFailed', { error: localizedError(e) })) })
        .finally(() => {
          setRemoving((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        })
    }, 280)
  }

  async function setDefault(providerId: string, modelId: string): Promise<void> {
    try {
      const r = await setDefaultProvider(providerId, modelId)
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      // The refreshed list carries the new default — no local write to mirror.
      await fetchRows()
    } catch (e) {
      toastError(t('toast.setDefaultFailed', { error: localizedError(e) }))
    }
  }

  /** Point the global speech engine at one of its provider's tts models —
   *  the call the TTS panel's own set-active makes. */
  async function setActiveEngine(providerId: string, modelId: string, name: string): Promise<void> {
    try {
      const r = await updateTtsEngine(providerId, modelId, { displayName: name, setActive: true })
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      await fetchRows()
    } catch (e) {
      toastError(t('toast.setActiveEngineFailed', { error: localizedError(e) }))
    }
  }

  const existingNames = useMemo(() => (rows ?? []).map(r => r.id), [rows])
  const visibleRows = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    const list = rows ?? []
    return q === '' ? list : list.filter(r => `${r.id} ${r.displayName} ${r.baseUrl}`.toLowerCase().includes(q))
  }, [rows, deferredFilter])
  const firstLoad = rows === null

  return (
    // No wrapping Card — flat page: header row + catalog search + list on canvas.
    <section className={`panel-page panel-page--list ${sc('providers-panel')}`}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('panel.title')}</h3>
          <span className="panel-page-sub">
            {t('panel.subtitle')}
          </span>
        </div>
        <div className="panel-page-actions">
          <SearchInput
            className={sc('providers-filter')}
            size="sm"
            value={filter}
            onValueChange={setFilter}
            placeholder={t('panel.filterPlaceholder')}
            aria-label={t('panel.filterAria')}
          />
          <RefreshButton
            label={t('panel.refresh')}
            busyLabel={t('panel.refreshingTitle')}
            busy={refreshing}
            onClick={() => void refresh()}
          />
          <Button variant="outline" onClick={() => { setShowAdd(true) }}>
            <Icon name="plus" size={12} /> {t('panel.addManual')}
          </Button>
          <Button variant="primary" onClick={() => { setCatalogOpen(true) }}>
            <Icon name="search" size={12} /> {t('panel.browseCatalog')}
          </Button>
        </div>
      </header>

      <div className="skills-installed">
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">{t('panel.eyebrow')}</span>
          <span className="skills-zone-meta">{rows === null ? <span className="ui-loading-inline"><LoadingIndicator size={12} /> {t('common.loading')}</span> : t('panel.count', { shown: visibleRows.length, total: rows.length })}</span>
          <span className="skills-zone-meta">
            {rows
              ? t('panel.sourceCounts', {
                local: rows.filter(r => r.source === 'local').length,
                dsh: rows.filter(r => r.source === 'default').length,
              })
              : null}
          </span>
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title={t('panel.loadFailed')}
            hint={loadError}
            action={{ label: t('panel.retry'), onClick: () => void refresh() }}
          />
        ) : firstLoad ? (
          <AdaptiveGridSkeleton
            variant="row"
            className="hit-list is-providers"
            rowHeight={PROVIDER_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={2}
            label={t('panel.loadingLabel')}
            onSkip={() => { setRows([]) }}
            skipHint={t('panel.skipLoading')}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            variant="empty"
            title={t('panel.emptyTitle')}
            hint={t('panel.emptyHint')}
          />
        ) : visibleRows.length === 0 ? (
          <EmptyState variant="empty" title={t('panel.noMatchTitle')} hint={t('panel.noMatchHint')} />
        ) : (
          <div className="hit-list is-providers">
            {visibleRows.map((r, i) => (
              <ProviderCard
                key={r.id}
                provider={r}
                defaultModel={defaultModel}
                activeTts={activeTts}
                onSetActiveEngine={(modelId, name) => void setActiveEngine(r.id, modelId, name)}
                delay={i}
                removing={removing.has(r.id)}
                onEdit={() => { setEditing(r) }}
                onConfigureUsage={() => { setUsageFor(r) }}
                usageTitle={usageTitle}
                onRemove={() => { remove(r.id) }}
                onSetDefault={modelId => void setDefault(r.id, modelId)}
              />
            ))}
          </div>
        )}
      </div>

      <UsageScriptModal
        provider={usageFor}
        script={usageFor?.meta?.usage_script}
        open={usageFor !== null}
        onClose={() => { setUsageFor(null) }}
        onSaved={() => void fetchRows()}
      />

      <ProviderAddModal
        open={showAdd || catalogPick !== null || editing !== null}
        {...(catalogPick ? { catalogPick } : {})}
        {...(editing
          ? {
            editing: {
              id: editing.id,
              displayName: editing.displayName,
              baseUrl: editing.baseUrl,
              api: editing.api,
              apiKey: editing.apiKey,
              ...(editing.icon ? { icon: editing.icon } : {}),
              ...(editing.iconUrl ? { iconUrl: editing.iconUrl } : {}),
              ...(editing.iconColor ? { iconColor: editing.iconColor } : {}),
              ...(editing.category ? { category: editing.category } : {}),
              ...(editing.apiKeyField ? { apiKeyField: editing.apiKeyField } : {}),
              ...(editing.providerType ? { providerType: editing.providerType } : {}),
              ...(editing.websiteUrl ? { websiteUrl: editing.websiteUrl } : {}),
              models: editing.models,
            },
          }
          : {})}
        existingNames={existingNames}
        onClose={() => {
          setShowAdd(false)
          setCatalogPick(null)
          setEditing(null)
        }}
        onSaved={async () => {
          await fetchRows()
        }}
      />
      <Modal
        open={catalogOpen}
        title={t('panel.catalogTitle')}
        size="lg"
        shellClassName={sc('catalog-modal')}
        hideConfirm
        onOpenChange={() => { setCatalogOpen(false) }}
        onConfirm={() => { setCatalogOpen(false) }}
      >
        <HubSearch
          kind="provider"
          onPick={(h) => { setCatalogPick(h); setCatalogOpen(false) }}
          placeholder={t('panel.catalogPlaceholder')}
        />
      </Modal>
    </section>
  )
}

function ProviderCard({
  provider,
  defaultModel,
  activeTts,
  onSetActiveEngine,
  delay,
  removing,
  onEdit,
  onConfigureUsage,
  usageTitle,
  onRemove,
  onSetDefault,
}: {
  provider: ProviderRow
  defaultModel: string
  /** `provider/modelId` of the global speech engine, and its setter. */
  activeTts: string
  onSetActiveEngine: (modelId: string, name: string) => void
  delay: number
  removing: boolean
  onEdit: () => void
  onConfigureUsage: () => void
  usageTitle: string
  onRemove: () => void
  onSetDefault: (modelId: string) => void
}): React.JSX.Element {
  const t = useT(NS)
  const isLocal = provider.source === 'local'
  // This card holds the default when any of its models is the live
  // "provider/modelId". The per-model pills below let the user pick
  // exactly which one — no blind cycling.
  const isDefault = provider.models.some(m => defaultModel === `${provider.id}/${m.id}`)
  // Models that can serve as the chat default (text output). tts / image /
  // video / audio / embedding stay in the count summary, not switchable.
  // Everything the provider serves, grouped by capability: the chat rows are
  // the only controls, and the rest are listed so the provider's whole surface
  // is visible without pretending to be pickable.
  const grouped = MODEL_KINDS.map(kind => ({
    kind,
    models: provider.models.filter(m => kindOf(m) === kind.key),
  })).filter(g => g.models.length > 0)
  // Bucket counts: llm / tts / image / video / audio / embedding.
  const counts = {
    llm: 0,
    tts: 0,
    image: 0,
    video: 0,
    audio: 0,
    embedding: 0,
  }
  for (const m of provider.models) {
    if (m.input.includes('tts')) counts.tts++
    else if (m.input.includes('image') || m.output?.includes('image')) counts.image++
    else if (m.output?.includes('video')) counts.video++
    else if (m.output?.includes('audio')) counts.audio++
    else if (m.output?.includes('embedding')) counts.embedding++
    else counts.llm++
  }
  // Render the kind breakdown in a fixed slot order so two providers
  // with the same kinds read as one row.
  const tiles: string[] = []
  if (counts.llm > 0) tiles.push(t('card.tileLlm', { count: counts.llm }))
  if (counts.tts > 0) tiles.push(t('card.tileTts', { count: counts.tts }))
  if (counts.image > 0) tiles.push(t('card.tileImage', { count: counts.image }))
  if (counts.video > 0) tiles.push(t('card.tileVideo', { count: counts.video }))
  if (counts.audio > 0) tiles.push(t('card.tileAudio', { count: counts.audio }))
  if (counts.embedding > 0) tiles.push(t('card.tileEmbedding', { count: counts.embedding }))
  if (tiles.length === 0 && provider.models.length > 0) {
    tiles.push(t('card.tileModels', { count: provider.models.length }))
  }
  const cardClass = [
    'hit-card',
    'is-clickable',
    // Scopes the meta-strip de-chrome + brand-dot plumbing in CSS.
    'provider-card',
    isDefault ? 'is-default' : '',
    removing ? 'is-removing' : '',
  ]
    .filter(Boolean)
    .join(' ')

  // Which capability group the card shows: the rows swap in place rather
  // than stacking every group, and the prev/next pair steps through them.
  const [groupIdx, setGroupIdx] = useState(0)
  const [showAllModels, setShowAllModels] = useState(false)
  const shownIndex = grouped.length === 0 ? 0 : Math.min(groupIdx, grouped.length - 1)
  const shown = grouped[shownIndex] ?? { kind: MODEL_KINDS[0], models: [] }
  const stepGroup = (dir: number): void => {
    if (grouped.length < 2) return
    setGroupIdx(i => (i + dir + grouped.length) % grouped.length)
  }

  // Card body click opens the edit modal (local only). Seed providers
  // reject the gesture — they're built-in.
  const handleCardClick = isLocal ? onEdit : () => {}
  const ariaLabel = isLocal ? t('card.editAria', { name: provider.displayName }) : t('card.builtinAria', { name: provider.displayName })
  return (
    <div
      role={isLocal ? 'button' : undefined}
      tabIndex={isLocal ? 0 : undefined}
      className={cardClass}
      style={
        {
          '--row-delay': rowDelay(delay),
          // Brand hue drives the resting pill dots — each provider keeps its
          // own color across cards (falls back to the accent when unset).
          '--provider-hue': provider.iconColor || 'var(--lucky-alias-state-business-primary)',
        } as React.CSSProperties
      }
      onClick={handleCardClick}
      onKeyDown={
        isLocal
          ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              handleCardClick()
            }
          }
          : undefined
      }
      aria-label={ariaLabel}
    >
      {/* Brand icon rides bare — no gradient tile behind it (ProviderIcon
          supplies its own fallback initials chip when there's no brand). */}
      <span className={sc('provider-lead')}>
        <span className="hit-card-icon hit-card-icon--bare" aria-hidden>
          <ProviderIcon icon={provider.icon} iconUrl={provider.iconUrl} name={provider.displayName} color={provider.iconColor} size={28} />
        </span>
        {/* The capability stepper sits under the mark, where the eye already
            rests on the card even when every modal-ism (a header hairline, a
            label) scrolls out of view. */}
        {grouped.length > 1 ? (
          <span className={sc('provider-models-nav')}>
            <button
              type="button"
              className={sc('provider-models-nav-btn is-up')}
              aria-label={t('card.prevCategory')}
              title={t('card.prevCategory')}
              onClick={(e) => { e.stopPropagation(); stepGroup(-1) }}
            >
              <Icon name="chevron-down" size={12} />
            </button>
            <button
              type="button"
              className={sc('provider-models-nav-btn')}
              aria-label={t('card.nextCategory')}
              title={t('card.nextCategory')}
              onClick={(e) => { e.stopPropagation(); stepGroup(1) }}
            >
              <Icon name="chevron-down" size={12} />
            </button>
          </span>
        ) : null}
      </span>

      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{provider.displayName}</span>
          {!isLocal ? <Tag tone="neutral">{provider.source === 'default' ? t('card.dshDefault') : t('card.locked')}</Tag> : null}
        </div>
        <div className="hit-card-byline" title={provider.baseUrl}>
          <Icon name="globe" size={10} /> {provider.baseUrl}
        </div>

        {grouped.length > 0 ? (
          <div
            className={sc('provider-models')}
            role="group"
            aria-label={t('card.groupAria', { name: provider.displayName, group: t(shown.kind.labelKey) })}
          >
            <span className={sc('provider-models-head')}>
              {t(shown.kind.labelKey)}
              {grouped.length > 1 ? (
                <em className={sc('provider-models-count')}>
                  {shownIndex + 1}/{grouped.length}
                </em>
              ) : null}
            </span>
            <div key={shown.kind.key} className={sc('provider-models-body')}>
              {shown.kind.key === 'chat' ? (
                <div className={sc('provider-model-list')}>
                  {(showAllModels ? shown.models : shown.models.slice(0, 12)).map((m) => {
                    const active = defaultModel === `${provider.id}/${m.id}`
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={sc(`provider-model${active ? ' is-default' : ''}`)}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (!active) onSetDefault(m.id)
                        }}
                        aria-pressed={active}
                        title={active ? t('card.currentDefault') : t('card.setDefault', { name: m.name })}
                      >
                        {active ? (
                          <Icon name="check" size={12} />
                        ) : (
                          <span className={sc('provider-model-dot')} aria-hidden />
                        )}
                        <span className={sc('provider-model-name')}>{m.name}</span>
                      </button>
                    )
                  })}
                  {shown.models.length > 12 ? (
                    <button
                      type="button"
                      className={sc('provider-more')}
                      onClick={(e) => { e.stopPropagation(); setShowAllModels(v => !v) }}
                    >
                      {showAllModels ? t('card.collapse') : t('card.showAll', { count: shown.models.length })}
                    </button>
                  ) : null}
                </div>
              ) : (
              // Capabilities a turn cannot bind: listed as plain rows — the
              // header says what they are, and not being a control is the
              // whole point of the shape.
              // Speech carries a global pick of its own, so its rows work like
              // the chat ones. The other capabilities have no global default
              // to point at, and a row that cannot be picked keeps the same
              // pill without any of the affordances.
                <div className={sc('provider-model-list')}>
                  {(showAllModels ? shown.models : shown.models.slice(0, 12)).map((m) => {
                    if (shown.kind.key === 'tts') {
                      const active = activeTts === `${provider.id}/${m.id}`
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className={sc(`provider-model${active ? ' is-default' : ''}`)}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (!active) onSetActiveEngine(m.id, m.name)
                          }}
                          aria-pressed={active}
                          title={active ? t('card.currentEngine') : t('card.setEngine', { name: m.name })}
                        >
                          {active ? (
                            <Icon name="check" size={12} />
                          ) : (
                            <span className={sc('provider-model-dot')} aria-hidden />
                          )}
                          <span className={sc('provider-model-name')}>{m.name}</span>
                        </button>
                      )
                    }
                    return (
                      <span key={m.id} className={sc('provider-model is-static')} title={m.id}>
                        <span className={sc('provider-model-name')}>{m.name}</span>
                      </span>
                    )
                  })}
                  {shown.models.length > 12 ? (
                    <button
                      type="button"
                      className={sc('provider-more')}
                      onClick={(e) => { e.stopPropagation(); setShowAllModels(v => !v) }}
                    >
                      {showAllModels ? t('card.collapse') : t('card.showAll', { count: shown.models.length })}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {/* Meta strip — quiet spec text (uppercase, tracked, interpuncts),
            not chips: the interactive model pills above own the chip
            language, this line only states facts. */}
        {tiles.length > 0 ? (
          <div className={sc('provider-meta')}>
            {tiles.map(t => (
              <span key={t} className={sc('provider-meta-item')}>
                {t}
              </span>
            ))}
            {provider.category ? <span className={sc('provider-meta-item')}>{provider.category}</span> : null}
            <span className={sc('provider-meta-item')}>{provider.api}</span>
          </div>
        ) : null}

        {provider.meta?.usage_script?.enabled ? (
          <UsageFooter providerId={provider.id} script={provider.meta.usage_script} isDefault={isDefault} />
        ) : null}
      </div>

      <div className="hit-card-actions">
        {provider.websiteUrl ? (
          <a
            href={provider.websiteUrl}
            target="_blank"
            rel="noreferrer"
            className={sc('reg-card-website')}
            title={provider.websiteUrl}
            onClick={(e) => { e.stopPropagation() }}
          >
            <Icon name="arrow-up-right" size={10} /> {hostOf(provider.websiteUrl)}
          </a>
        ) : (
          <span className="hit-card-source">{provider.api}</span>
        )}
        {/* Bottom-right action cluster (market-row anatomy): default
            badge + delete — clicking the card body opens edit, so delete
            is the only destructive affordance and lives in the corner. */}
        <span className="hit-card-mini-actions">
          {isDefault ? (
            <span className="hit-card-installed">
              <Icon name="check" size={13} /> {t('card.defaultBadge')}
            </span>
          ) : null}
          <Button
            variant="ghost"
            iconOnly
            className={sc('provider-usage-btn')}
            onClick={(e) => {
              e.stopPropagation()
              onConfigureUsage()
            }}
            title={usageTitle}
            aria-label={`${usageTitle} · ${provider.displayName}`}
          >
            <Icon name="settings" size={14} />
          </Button>
          {isLocal ? (
            <Button
              variant="ghost"
              iconOnly
              className="list-del"
              onClick={(e) => {
                e.stopPropagation()
                onRemove()
              }}
              title={t('common.delete')}
              aria-label={t('card.deleteAria', { name: provider.displayName })}
            >
              <Icon name="trash" size={14} />
            </Button>
          ) : null}
        </span>
      </div>
    </div>
  )
}
