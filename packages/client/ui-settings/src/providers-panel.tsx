import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// Providers panel — manage LLM providers + TTS engines in one surface.
//
// `source: 'seed'` / `source: 'default'` entries are read-only (edit/delete
// hidden); `source: 'local'` entries are full CRUD. Data comes from
// /api/v1/providers (config.json seed + the dsh settings bridge merged, plus
// dsh adapter-shipped routes like deepseek-official).
//
// Card follows cc-switch's horizontal row layout: brand icon tile on the left,
// name + URL line in the middle, hover-revealed delete on the right (clicking
// the card opens edit), per-model default pills underneath. The card that
// currently holds the default model gets a blue highlight.

import { useEffect, useMemo, useState } from 'react'
import type { ProviderMeta } from '@lucky/settings'
import { EmptyState, Button, AdaptiveGridSkeleton, Badge } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { HubSearch, type CatalogHit } from './tools/hub-search'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay } from './tools/shared'
import { ProviderAddModal } from './providers/provider-add-modal'
import { UsageFooter } from './providers/usage-footer'
import { UsageScriptModal } from './providers/usage-script-modal'
import css from './providers-panel.module.css'
import { makeScoped } from './scoped'
import {
  listProviders,
  removeProvider,
  setDefaultProvider,
} from '@lucky/client-runtime/apis/providers.js'

const sc = makeScoped(css)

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
interface ProviderRow {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  meta?: ProviderMeta
  source: 'seed' | 'local' | 'default'
  models: ProviderModel[]
}

/** Hostname of a URL for the compact website link (cc-switch shows one
 *  URL line per card). Falls back to the raw string on parse failure. */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function ProvidersPanel(): React.JSX.Element {
  const [rows, setRows] = useState<ProviderRow[] | null>(null)
  // The live "provider/modelId" default — drives the DEFAULT badge on the
  // card that currently holds it. Seeded from the list response and updated
  // optimistically from setDefault's returned primary so the click has
  // immediate feedback instead of looking like a no-op.
  const [defaultModel, setDefaultModel] = useState('')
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
  const [searchActive, setSearchActive] = useState(false)

  const fetchRows = async (): Promise<void> => {
    try {
      const { providers, defaultModel: dm } = await listProviders()
      setRows(providers)
      setDefaultModel(dm)
      setLoadError(null)
    } catch (e) {
      if (rows === null) setLoadError(e instanceof Error ? errorMessage(e) : String(e))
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

  function remove(id: string): void {
    if (removing.has(id)) return
    setRemoving(prev => new Set(prev).add(id))
    window.setTimeout(() => {
      void removeProvider(id)
        .then(async (r) => {
          if (!r.ok && r.status === 0) setLoadError('后端不可达 — 检查 lucky 是否在运行')
          await fetchRows()
        })
        .catch((e: unknown) => { setLoadError(e instanceof Error ? errorMessage(e) : String(e)) })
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
      if (!r.ok) {
        setLoadError(r.error ?? `HTTP ${r.status}`)
        return
      }
      // The refreshed list carries the new default — no local write to mirror.
      await fetchRows()
    } catch (e) {
      setLoadError(e instanceof Error ? errorMessage(e) : String(e))
    }
  }

  const existingNames = useMemo(() => (rows ?? []).map(r => r.id), [rows])
  const firstLoad = rows === null

  return (
    // No wrapping Card — flat page: header row + catalog search + list on canvas.
    <section className="panel-page panel-page--list">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>Providers</h3>
          <span className="panel-page-sub">
            LLM 供应商 + TTS 引擎 · 浏览 catalog 一键添加 · 手动添加支持自定义 endpoint
          </span>
        </div>
        <div className="panel-page-actions">
          <Button variant="secondary" onClick={() => void refresh()} disabled={refreshing}>
            <Icon name="reset" size={12} /> 刷新
          </Button>
          <Button variant="primary" onClick={() => { setShowAdd(true) }}>
            <Icon name="plus" size={12} /> 手动添加
          </Button>
        </div>
      </header>

      <HubSearch
        kind="provider"
        onPick={(h) => { setCatalogPick(h) }}
        onActiveChange={setSearchActive}
        placeholder="浏览 catalog — claude, gpt, qwen, deepseek, gemini…"
      />

      <div className="skills-installed" hidden={searchActive}>
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">CONFIGURED</span>
          <span className="skills-zone-meta">{rows === null ? '加载中…' : `${rows.length} 个`}</span>
          <span className="skills-zone-meta">
            {rows
              ? `${rows.filter(r => r.source === 'local').length} 本地 · ${rows.filter(r => r.source === 'seed').length} 内置 · ${rows.filter(r => r.source === 'default').length} DSH`
              : null}
          </span>
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title="加载失败"
            hint={loadError}
            action={{ label: '重试', onClick: () => void refresh() }}
          />
        ) : firstLoad ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={2}
            onSkip={() => { setRows([]) }}
            skipHint="点击跳过加载"
          />
        ) : rows.length === 0 ? (
          <EmptyState
            variant="empty"
            title="还没有 provider"
            hint="在上方浏览 catalog 一键添加，或点「手动添加」填一个"
          />
        ) : (
          <div className="hit-list">
            {rows.map((r, i) => (
              <ProviderCard
                key={r.id}
                provider={r}
                defaultModel={defaultModel}
                delay={i}
                removing={removing.has(r.id)}
                onEdit={() => { setEditing(r) }}
                onConfigureUsage={() => { setUsageFor(r) }}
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
    </section>
  )
}

function ProviderCard({
  provider,
  defaultModel,
  delay,
  removing,
  onEdit,
  onConfigureUsage,
  onRemove,
  onSetDefault,
}: {
  provider: ProviderRow
  defaultModel: string
  delay: number
  removing: boolean
  onEdit: () => void
  onConfigureUsage: () => void
  onRemove: () => void
  onSetDefault: (modelId: string) => void
}): React.JSX.Element {
  const isLocal = provider.source === 'local'
  // This card holds the default when any of its models is the live
  // "provider/modelId". The per-model pills below let the user pick
  // exactly which one — no blind cycling.
  const isDefault = provider.models.some(m => defaultModel === `${provider.id}/${m.id}`)
  // Models that can serve as the chat default (text output). tts / image /
  // video / audio / embedding stay in the count summary, not switchable.
  const chatModels = provider.models.filter(m => (m.output ?? m.input).includes('text'))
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
  if (counts.llm > 0) tiles.push(`${counts.llm} LLM`)
  if (counts.tts > 0) tiles.push(`${counts.tts} TTS`)
  if (counts.image > 0) tiles.push(`${counts.image} IMG`)
  if (counts.video > 0) tiles.push(`${counts.video} VID`)
  if (counts.audio > 0) tiles.push(`${counts.audio} AUD`)
  if (counts.embedding > 0) tiles.push(`${counts.embedding} EMB`)
  if (tiles.length === 0 && provider.models.length > 0) {
    tiles.push(`${provider.models.length} model${provider.models.length > 1 ? 's' : ''}`)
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

  // Card body click opens the edit modal (local only). Seed providers
  // reject the gesture — they're built-in.
  const handleCardClick = isLocal ? onEdit : () => {}
  const ariaLabel = isLocal ? `编辑 ${provider.displayName}` : `${provider.displayName} (内置 · 不可编辑)`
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
          '--provider-hue': provider.iconColor || 'var(--dsw-alias-state-business-primary)',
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
      <span className="hit-card-icon hit-card-icon--bare" aria-hidden>
        <ProviderIcon icon={provider.icon} name={provider.displayName} color={provider.iconColor} size={28} />
      </span>

      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{provider.displayName}</span>
          {!isLocal ? <Badge variant="neutral">{provider.source === 'default' ? 'DSH 默认' : 'LOCKED'}</Badge> : null}
        </div>
        <div className="hit-card-byline" title={provider.baseUrl}>
          <Icon name="globe" size={10} /> {provider.baseUrl}
        </div>

        {chatModels.length > 0 ? (
          <div className={sc('provider-models')} role="group" aria-label={`${provider.displayName} 的默认模型`}>
            <div className={sc('provider-model-list')}>
              {chatModels.map((m) => {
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
                    title={active ? '当前默认模型' : `设为默认模型：${m.name}`}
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
              <Icon name="check" size={13} /> 默认
            </span>
          ) : null}
          <button
            type="button"
            className={sc(`reg-card-mini-btn${provider.meta?.usage_script?.enabled ? ' is-on' : ''}`)}
            onClick={(e) => {
              e.stopPropagation()
              onConfigureUsage()
            }}
            title="配置用量查询"
            aria-label={`配置 ${provider.displayName} 的用量查询`}
          >
            <Icon name="settings" size={12} />
          </button>
          {isLocal ? (
            <button
              type="button"
              className="reg-card-mini-btn is-danger"
              onClick={(e) => {
                e.stopPropagation()
                onRemove()
              }}
              title="删除"
              aria-label={`删除 ${provider.displayName}`}
            >
              <Icon name="trash" size={12} />
            </button>
          ) : null}
        </span>
      </div>
    </div>
  )
}
