// RegistrySearch — the unified "search a registry → pick or install" surface.
// Serves three modes via `kind`:
//   - 'skill' / 'mcp' → install-based cards (HubHitCard)
//   - 'provider'       → pick-based cards (ProviderHitCard), with source tabs + pagination
//
// Shared skeleton: search bar, debounce, sources fetch, SourcesModal,
// hit-list (plugin-market rows), AdaptiveGridSkeleton, error/empty states.
// Differences are slotted via conditional rendering on `kind`.
//
// While a query is live the hit rows REPLACE the host tab's installed
// list (`onActiveChange(true)` — the parent hides its list section);
// clearing the query fires onActiveChange(false) and the list returns.
//
// Clicking a hit row (or Enter on it) opens the full pre-install
// PreviewModal; the inline install/pick pills keep their direct action
// via stopPropagation.

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { EmptyState, AdaptiveGridSkeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { useUIActions } from '@lucky/client-runtime/stores/ui-store.js'
import type { RegistryHit, RegistrySource, McpInstallSpec } from '@lucky/contracts/types.js'
import css from '../tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { SourcesModal } from './sources-modal'
import { PreviewModal, formatCtx, type PreviewHit } from './hub-preview'
import { rowDelay, tileInitial } from '@lucky/ui-settings/tools/shared.js'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { addMcpServer, searchMcp, mcpSources } from '@lucky/client-runtime/apis/mcp.js'
import { providerCatalog, providerSources } from '@lucky/client-runtime/apis/providers.js'
import { installSkill, searchSkills, skillSources } from '@lucky/client-runtime/apis/skills.js'
import type { CatalogHit } from '@lucky/ui-settings/tools/shared.js'
export type { CatalogHit } from '@lucky/ui-settings/tools/shared.js'

const m = makeScoped(css)

// ── CatalogHit (provider mode) ──────────────────────────────────────

// ── Props ───────────────────────────────────────────────────────────
interface HubSearchProps {
  kind: 'skill' | 'mcp' | 'provider'
  placeholder: string
  /** skill/mcp: installed identifiers for INSTALLED badge. Not used in provider mode. */
  installedKeys?: Set<string>
  /** skill/mcp: called after a successful install. Receives the installed
   *  item's name so the caller can poll the list until the entry lands. */
  onInstalled?: (installedKey?: string) => void
  /** skill: prompt suggestion chips. */
  prompts?: readonly string[]
  /** provider: called when a catalog hit is picked. */
  onPick?: (hit: CatalogHit) => void
  /** Manual/custom entry outside the registry catalog. Skill mode falls back
   *  to the source manager (custom adapters are plugin-registered code). */
  onCustom?: () => void
  /** Fires whenever the search view takes / releases the section:
   *  true while a query is live (hit rows or the direct-install card
   *  are showing), false once the query is cleared. Hosts hide their
   *  installed list while true so the results replace it. */
  onActiveChange?: (active: boolean) => void
}

// ── Helpers ─────────────────────────────────────────────────────────
const DEBOUNCE_MS = 500
const PAGE_SIZE = 60
const HIT_ROW_PX = 116
/** Progressive-reveal chunk: results mount CHUNK cards per frame instead
 *  of one wall of 60 — the first paint stays small and cheap. */
const REVEAL_CHUNK = 16

const isProvider = (kind: string): boolean => kind === 'provider'
const isSkill = (kind: string): boolean => kind === 'skill'

function searchFn(kind: string, q: string, sourceId?: string) {
  if (isProvider(kind)) return providerCatalog(q, sourceId, { limit: PAGE_SIZE, offset: 0 })
  return isSkill(kind) ? searchSkills(q) : searchMcp(q)
}

function mcpInstalled(hit: RegistryHit, installedLower: Set<string>): boolean {
  return installedLower.has(hit.name.toLowerCase())
}

/** Stable row identity across both hit shapes — how the list knows which
 *  row the open detail belongs to. */
function hitKey(h: PreviewHit): string {
  return 'registryId' in h ? `${h.registryId}:${h.id}` : `${h.providerId}/${h.model.id}`
}

function specToAdd(
  name: string,
  spec: McpInstallSpec,
):
  | { name: string; command: string; args: string[]; env?: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' } {
  if ('command' in spec) return { name, command: spec.command, args: spec.args ?? [], env: spec.env }
  return {
    name,
    url: spec.url,
    ...(spec.headers ? { headers: spec.headers } : {}),
    ...(spec.auth ? { auth: spec.auth } : {}),
  }
}

// formatCtx (token-count shorthand) moved to ./hub-preview — the preview
// modal's model rows reuse it.

// Icon-chip initial lookup (tileInitial) lives in ./shared — the
// installed lists render the same row anatomy and must color-match the
// search hits.

// ── Component ───────────────────────────────────────────────────────
export function HubSearch({
  kind,
  placeholder,
  installedKeys,
  onInstalled,
  prompts,
  onPick,
  onCustom,
  onActiveChange,
}: HubSearchProps): React.JSX.Element {
  const provider = isProvider(kind)
  const { toast } = useUIActions()

  // Search
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [hits, setHits] = useState<RegistryHit[] | CatalogHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  // Progressive reveal — how many hits are currently mounted (see
  // REVEAL_CHUNK). Kept in a ref so the sentinel callback reads/writes
  // without racing React state.
  const [rendered, setRendered] = useState(0)
  const renderedRef = useRef(0)

  // Provider-only: pagination + source tabs
  const [total, setTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [sourceId, setSourceId] = useState('')
  const epochRef = useRef(0)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  // Skill/MCP-only: install flow
  const [installing, setInstalling] = useState<string | null>(null)
  const [installError, setInstallError] = useState<{ id: string; msg: string } | null>(null)
  const [installedLocal, setInstalledLocal] = useState<Set<string>>(new Set())
  const [justInstalled, setJustInstalled] = useState<string | null>(null)

  // Row-click preview — one full-detail modal for whichever hit row was
  // opened. Provider rows flip from pick-on-click to preview-then-pick:
  // the preview's 添加 hands the same CatalogHit to the existing onPick.
  const [previewHit, setPreviewHit] = useState<PreviewHit | null>(null)
  const openPreview = useCallback((hit: PreviewHit) => { setPreviewHit(hit) }, [])

  // Shared
  const [manageOpen, setManageOpen] = useState(false)
  const [sources, setSources] = useState<RegistrySource[]>([])
  // An empty source list is also the state of a registry with nothing
  // enabled — the zone meta must not tell the user to go enable one while
  // the read is still in flight.
  const [sourcesLoaded, setSourcesLoaded] = useState(false)

  // ── Sources fetch ─────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    void (
      provider
        ? providerSources()
        : isSkill(kind)
          ? skillSources()
          : mcpSources()
    )
      .then((s) => {
        if (cancelled) return
        const arr = Array.isArray(s) ? s : []
        setSources(arr)
        if (provider && arr.length > 0 && !arr.some((x: RegistrySource) => x.id === sourceId)) setSourceId(arr[0].id)
      })
      .catch(() => {
        if (!cancelled) setSources([])
      })
      .finally(() => {
        if (!cancelled) setSourcesLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [kind])

  // ── Provider: fetch one page ──────────────────────────────────────
  const fetchPage = useCallback(async (offset: number, qText: string, srcId: string): Promise<void> => {
    const epoch = epochRef.current
    if (offset === 0) setSearching(true)
    else setLoadingMore(true)
    try {
      const r = await providerCatalog(qText, srcId, { limit: PAGE_SIZE, offset })
      if (epoch !== epochRef.current) return
      if (!r) {
        if (offset === 0) setHits([])
        setSearchError('后端无响应')
        return
      }
      const page = Array.isArray(r.results) ? r.results : []
      setHits(prev => (offset === 0 ? page : [...(prev as CatalogHit[]), ...page]))
      setTotal(typeof r.total === 'number' ? r.total : page.length)
      setSearchError(r.error ?? null)
    } catch (e) {
      if (epoch !== epochRef.current) return
      setSearchError(e instanceof Error ? errorMessage(e) : String(e))
    } finally {
      if (epoch === epochRef.current) {
        setSearching(false)
        setLoadingMore(false)
      }
    }
  }, [])

  // ── Debounced search ──────────────────────────────────────────────
  useEffect(() => {
    const q = deferredQuery.trim()
    // Provider: needs sourceId; skill/mcp: needs query; direct-install skips search
    const directInstall = isSkill(kind) && /\//.test(q) && q.length > 2
    if (!q || (provider && !sourceId) || directInstall) {
      setHits(null)
      setSearching(false)
      setSearchError(null)
      if (provider) setTotal(null)
      return
    }
    epochRef.current++
    if (provider) {
      const t = window.setTimeout(() => {
        void fetchPage(0, q, sourceId)
      }, DEBOUNCE_MS)
      return () => { window.clearTimeout(t) }
    }
    // Skill/MCP: simple debounce
    let cancelled = false
    const t = window.setTimeout(() => {
      if (cancelled) return
      setSearching(true)
      void searchFn(kind, q)
        .then((r) => {
          if (cancelled) return
          setSearching(false)
          if (r?.error) {
            setSearchError(r.error)
            setHits([])
            return
          }
          setHits(Array.isArray(r?.results) ? r.results : [])
        })
        .catch((e: unknown) => {
          if (cancelled) return
          setSearching(false)
          setSearchError(e instanceof Error ? errorMessage(e) : String(e))
          setHits([])
        })
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(t)
    }
  }, [deferredQuery, kind, sourceId, fetchPage])

  // ── Progressive reveal ─────────────────────────────────────────────
  // While a new query debounces, previous results stay mounted (rendered
  // = 0 renders the full old list — typing never blanks the panel). When
  // fresh hits land, only the first CHUNK mounts; deeper rows mount via
  // the scroll sentinel below. Steady-state DOM stays bounded to ~2
  // viewports no matter how many hits the registry returns.
  useEffect(() => {
    renderedRef.current = 0
    setRendered(0)
  }, [deferredQuery, kind])

  useEffect(() => {
    const total = hits ? hits.length : 0
    const next = Math.max(renderedRef.current, Math.min(REVEAL_CHUNK, total))
    if (next !== renderedRef.current) {
      renderedRef.current = next
      setRendered(next)
    }
  }, [hits])

  // Scroll-driven reveal — when the mounted tail nears the viewport,
  // mount the next CHUNK. The provider's page-fetch observer below runs
  // on the same sentinel node; this one is the local-mount side.
  const moreLocal = rendered > 0 && rendered < (hits?.length ?? 0)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || searching) return
        const total = hits ? hits.length : 0
        if (renderedRef.current <= 0 || renderedRef.current >= total) return
        renderedRef.current = Math.min(total, renderedRef.current + REVEAL_CHUNK)
        setRendered(renderedRef.current)
      },
      { rootMargin: '0px 0px 400px 0px' },
    )
    io.observe(el)
    return () => { io.disconnect() }
  }, [hits, searching, provider])

  // ── Provider: infinite scroll ─────────────────────────────────────
  const hasMore = provider && total !== null && hits !== null && hits.length < total
  useEffect(() => {
    if (!provider) return
    const el = sentinelRef.current
    if (!el || !hasMore) return
    const q = query.trim()
    if (!q || !sourceId) return
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries.at(0)
        if (!e?.isIntersecting || searching || loadingMore) return
        void fetchPage(hits.length, q, sourceId)
      },
      { rootMargin: '0px 0px 400px 0px' },
    )
    io.observe(el)
    return () => { io.disconnect() }
  }, [provider, hasMore, hits, searching, loadingMore, query, sourceId, fetchPage])

  // ── Skill/MCP: install ────────────────────────────────────────────
  // Stable identity (useCallback) so memoized cards skip re-renders on
  // keystrokes — the callback is the only per-card prop that changes.
  const installHit = useCallback(
    async (hit: RegistryHit): Promise<void> => {
      if (installing || !onInstalled) return
      setInstalling(hit.id)
      setInstallError(null)
      // mcp `add` can save-but-fail-to-connect; that lands an inline error
      // on the card instead of a success toast (still counts as installed).
      let connected = true
      try {
        if (isSkill(kind)) {
          await installSkill({ source: hit.id, registryId: hit.registryId })
        } else if (hit.spec) {
          const r = await addMcpServer(specToAdd(hit.name, hit.spec))
          // `!r.ok` is an HTTP-level failure (409 duplicate, validation);
          // `data.status === 'error'` is saved-but-failed-mount (e.g. a remote
          // server wanting credentials).
          if (!r.ok) {
            setInstallError({ id: hit.id, msg: r.error ?? `HTTP ${r.status}` })
            return
          }
          if (r.data.status === 'error') {
            connected = false
            setInstallError({ id: hit.id, msg: r.data.error ?? '已保存，但连接失败' })
          }
        } else return
        setInstalledLocal(prev => new Set(prev).add(hit.id))
        setJustInstalled(hit.id)
        window.setTimeout(() => { setJustInstalled(cur => (cur === hit.id ? null : cur)) }, 1300)
        if (connected) toast(`「${hit.name}」安装成功`, 2600, undefined, 'success')
        // The backend writes the installed entry asynchronously (clone /
        // connect), so a single refetch can race and miss it - the "list
        // didn't refresh" bug. Pass the hit name; the caller polls with
        // backoff until the entry actually appears in the list.
        onInstalled(hit.name)
      } catch (e) {
        setInstallError({ id: hit.id, msg: e instanceof Error ? errorMessage(e) : String(e) })
      } finally {
        setInstalling(null)
      }
    },
    [kind, installing, onInstalled, toast],
  )

  async function installDirect(): Promise<void> {
    const source = query.trim()
    if (!source || !onInstalled) return
    setInstalling(source)
    try {
      await installSkill({ source })
      setQuery('')
      toast(`「${source}」安装成功`, 2600, undefined, 'success')
      onInstalled()
    } catch {
      /* swallow */
    } finally {
      setInstalling(null)
    }
  }

  // ── Derived ───────────────────────────────────────────────────────
  const directInstall = !provider && isSkill(kind) && /\//.test(query.trim()) && query.trim().length > 2
  const visibleHits = useMemo(
    () =>
      hits && kind === 'mcp'
        ? [...new Map((hits as RegistryHit[]).map(h => [h.name.toLowerCase(), h])).values()]
        : hits,
    [hits, kind],
  )
  // The progressive-reveal slice. rendered = 0 (query debouncing) keeps
  // the previous list fully mounted; otherwise only `rendered` cards.
  const shownHits = useMemo(
    () => (rendered > 0 ? visibleHits?.slice(0, rendered) : visibleHits) ?? null,
    [visibleHits, rendered],
  )
  const registryName = (id: string): string => sources.find(s => s.id === id)?.name ?? id
  const hasQuery = !!query.trim()
  const sourceName = sources.find(s => s.id === sourceId)?.name ?? ''
  const customEntry = onCustom ?? (isSkill(kind) ? () => { setManageOpen(true) } : null)
  const customLabel = isSkill(kind) ? '自定义来源 / 适配器' : kind === 'mcp' ? '手动添加 MCP' : '手动添加供应商'

  // Preview install state mirrors the hit card's computation, so the
  // modal's button flips to 已安装 in step with the card behind it.
  const openKey = previewHit ? hitKey(previewHit) : null
  const previewReg = previewHit && 'registryId' in previewHit ? previewHit : null
  const previewInstalled = previewReg
    ? (isSkill(kind)
      ? (installedKeys?.has(previewReg.id) ?? false)
      : mcpInstalled(previewReg, installedKeys ?? new Set())) || installedLocal.has(previewReg.id)
    : false

  // Report section ownership — hosts hide their installed list while the
  // search view (hit rows or the direct-install card) is showing.
  useEffect(() => {
    onActiveChange?.(hasQuery)
  }, [hasQuery, onActiveChange])
  const metaCount = provider
    ? hits && total !== null
      ? hits.length < total
        ? `${hits.length} / ${total} 个`
        : `${total} 个`
      : hits
        ? `${hits.length} 个`
        : ''
    : searching
      ? '搜索中…'
      : searchError
        ? null
        : sources.length === 0
          ? null
          : visibleHits
            ? `${visibleHits.length} 个匹配 · 来源 ${sources.length}`
            : ''

  return (
    <div className={m(`skills-search${hasQuery ? ' is-results' : ''}`)}>
      {/* Slot: source tabs (provider only) */}
      {provider && sources.length > 1 ? (
        <div className={m('skills-search-sources')} role="tablist">
          {sources.map(s => (
            <button
              type="button"
              key={s.id}
              role="tab"
              aria-selected={s.id === sourceId}
              className={m(`skills-search-source${s.id === sourceId ? ' is-on' : ''}`)}
              onClick={() => { setSourceId(s.id) }}
              title={s.baseUrl}
            >
              {s.name}
            </button>
          ))}
        </div>
      ) : null}

      {/* Shared: search bar */}
      <div className={m('skills-search-bar')}>
        <span className={m('skills-search-icon')} aria-hidden>
          <Icon name="search" size={15} />
        </span>
        <input
          type="text"
          className={m('skills-search-input')}
          placeholder={placeholder}
          value={query}
          onChange={(e) => { setQuery(e.currentTarget.value) }}
          onKeyDown={
            !provider && isSkill(kind)
              ? (e) => {
                if (e.key === 'Enter' && directInstall) void installDirect()
              }
              : undefined
          }
          autoComplete="off"
          spellCheck={false}
        />
        <span className={m('skills-search-actions')}>
          {!hasQuery && customEntry ? (
            <button
              type="button"
              className={m('skills-search-custom-inline')}
              onClick={customEntry}
              title={customLabel}
              aria-label={customLabel}
            >
              <Icon name="plus" size={12} />
              <span>自定义</span>
            </button>
          ) : null}
          {query ? (
            <button
              type="button"
              className={m('skills-search-clear')}
              onClick={() => { setQuery('') }}
              aria-label="清空搜索"
              title="清空"
            >
              <Icon name="close" size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className={m('skills-search-gear')}
            onClick={() => { setManageOpen(true) }}
            title="来源管理"
            aria-label="管理安装来源"
          >
            <Icon name="settings" size={14} />
          </button>
        </span>
      </div>

      {/* Slot: prompt chips (skill only) */}
      {prompts && prompts.length > 0 ? (
        <div className={m('skills-search-prompts')}>
          {prompts.map(p => (
            <button key={p} type="button" className={m('skills-search-prompt')} onClick={() => { setQuery(p) }}>
              {p}
            </button>
          ))}
        </div>
      ) : null}

      {/* Slot: direct install (skill only) */}
      {hasQuery && directInstall ? (
        <div className={m('skills-hub')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">DIRECT INSTALL</span>
            <span className="skills-zone-meta">检测到 hub id 格式 — 直接安装</span>
          </div>
          <div className="hit-list">
            <div className={`hit-card${installing === query.trim() ? ' is-connecting' : ''}`}>
              <span className="hit-card-icon" aria-hidden>
                {tileInitial(query.trim())}
              </span>
              <div className="hit-card-info">
                <div className="hit-card-name-line">
                  <span className="hit-card-name">{query.trim()}</span>
                  <span className="hit-card-byline">hub id · direct</span>
                </div>
                <div className="hit-card-desc hit-card-desc--id" title={query.trim()}>
                  按 Enter 或点右侧按钮直接安装
                </div>
              </div>
              <div className="hit-card-actions">
                <span className="hit-card-source">hub</span>
                <button
                  type="button"
                  className={m('hit-card-install-btn')}
                  onClick={() => void installDirect()}
                  disabled={installing !== null}
                >
                  {installing === query.trim() ? '…' : '+ 安装'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Results */}
      {hasQuery && !directInstall ? (
        <div className={m('skills-hub')}>
          <div className="skills-zone-head">
            {/* Slot: zone eyebrow */}
            <span className="skills-zone-eyebrow">
              {provider
                ? sourceName
                  ? `CATALOG · ${sourceName.toUpperCase()}`
                  : 'CATALOG'
                : isSkill(kind)
                  ? 'HUB RESULTS'
                  : 'REGISTRY RESULTS'}
            </span>
            {/* Slot: meta */}
            <span className="skills-zone-meta">
              {provider ? (
                searching ? (
                  '搜索中…'
                ) : searchError ? (
                  <span className={m('is-error')}>× 来源不可达</span>
                ) : (
                  metaCount
                )
              ) : searching ? (
                '搜索中…'
              ) : searchError ? (
                <span className={m('is-error')}>× 来源不可达</span>
              ) : !sourcesLoaded ? (
                '加载中…'
              ) : sources.length === 0 ? (
                <span className={m('is-error')}>无可用来源 · 点齿轮开启</span>
              ) : visibleHits ? (
                `${visibleHits.length} 个匹配 · 来源 ${sources.length}`
              ) : (
                ''
              )}
            </span>
          </div>

          {/* Error detail line — the envelope's per-source message, all kinds */}
          {searchError && !searching ? (
            <div className={m('skills-search-error')}>
              <Icon name="alert-triangle" size={13} /> {searchError}
              {provider ? '（仍可手动添加）' : null}
            </div>
          ) : null}

          {/* Slot: skeleton */}
          {searching && (!hits || hits.length === 0) ? (
            <AdaptiveGridSkeleton variant="row" rowHeight={HIT_ROW_PX} min={2} />
          ) : /* Slot: empty state */ visibleHits && visibleHits.length === 0 ? (
            provider ? (
              <div className={m('skills-search-empty')}>没有匹配的 model</div>
            ) : (
              <EmptyState
                variant="empty"
                title={isSkill(kind) ? '没有匹配的 skill' : '没有匹配的 server'}
                hint="换个关键词，或在齿轮里添加自定义来源"
              />
            )
          ) : /* Slot: hit list */ shownHits && shownHits.length > 0 ? (
            <div className="hit-list">
              {/* No per-query key — reused ids keep their DOM (no blink while
                  the next query debounces); fresh cards mount with the
                  reg-card-in stagger for the "results arriving" feel. Delay
                  wraps per-chunk so late mounts never sit frozen at opacity 0
                  waiting out a stale stagger. */}
              {provider
                ? (shownHits as CatalogHit[]).map((hit, i) => (
                  <ProviderHitCard
                    key={`${hit.providerId}/${hit.model.id}`}
                    hit={hit}
                    active={openKey === hitKey(hit)}
                    onOpen={openPreview}
                    onPick={onPick}
                    delay={i % REVEAL_CHUNK}
                  />
                ))
                : (shownHits as RegistryHit[]).map((h, i) => (
                  <HubHitCard
                    key={`${h.registryId}:${h.id}`}
                    hit={h}
                    kind={kind as 'skill' | 'mcp'}
                    registryName={registryName(h.registryId)}
                    installed={
                      (isSkill(kind) ? installedKeys?.has(h.id) : mcpInstalled(h, installedKeys ?? new Set())) ||
                        installedLocal.has(h.id)
                    }
                    installing={installing === h.id}
                    justInstalled={justInstalled === h.id}
                    active={openKey === hitKey(h)}
                    error={installError?.id === h.id ? installError.msg : undefined}
                    onInstall={installHit}
                    onOpen={openPreview}
                    delay={i % REVEAL_CHUNK}
                  />
                ))}
              {/* Reveal sentinel — local progressive mount for skill/mcp,
                  page-2 fetch for provider (separate observer above). The
                  "已到底" note only appears once a list actually scrolled
                  (i.e. exceeded one chunk). */}
              <div ref={sentinelRef} className={m('skills-search-sentinel')} aria-hidden>
                {loadingMore ? (
                  <span className={m('skills-search-pulse')} />
                ) : moreLocal ? (
                  <span className={m('skills-search-more')}>滚动加载更多…</span>
                ) : provider && hasMore ? null : !searching && (hits?.length ?? 0) > REVEAL_CHUNK ? (
                  <span className={m('skills-search-more')}>已到底</span>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <SourcesModal
        kind={provider ? 'provider' : kind}
        open={manageOpen}
        onClose={() => {
          setManageOpen(false)
          void (
            provider ? providerSources() : isSkill(kind) ? skillSources() : mcpSources()
          ).then((s) => { setSources(Array.isArray(s) ? s : []) })
        }}
      />

      {/* Full pre-install preview for the opened hit row. Install reuses
          installHit so the card behind the modal flips in step. */}
      {previewHit ? (
        <PreviewModal
          kind={provider ? 'provider' : kind}
          hit={previewHit}
          sourceId={provider ? sourceId : undefined}
          installed={previewInstalled}
          installing={previewReg !== null && installing === previewReg.id}
          onInstall={provider ? undefined : installHit}
          onPick={onPick}
          onClose={() => { setPreviewHit(null) }}
        />
      ) : null}
    </div>
  )
}

// ── Provider card (pick-based) ──────────────────────────────────────
// memo'd — cards must NOT re-render on keystrokes (the query re-renders
// HubSearch; card props are stable except hit/delay which only change
// when the result set changes). Row anatomy mirrors the market listing:
// gradient tile (brand icon) | model name + provider/model byline +
// capability pills | baseUrl + 添加 pill on the right rail. The row
// opens the full preview; the pill keeps the direct pick.
const ProviderHitCard = memo(function ProviderHitCard({
  hit,
  active,
  onOpen,
  onPick,
  delay,
}: {
  hit: CatalogHit
  active: boolean
  onOpen: (hit: CatalogHit) => void
  onPick?: (hit: CatalogHit) => void
  delay: number
}): React.JSX.Element {
  const pills: React.JSX.Element[] = []
  if (hit.model.contextWindow) {
    pills.push(
      <span key="ctx" className="hit-tag">
        {formatCtx(hit.model.contextWindow)} ctx
      </span>,
    )
  }
  if (hit.model.maxTokens) {
    pills.push(
      <span key="out" className="hit-tag">
        {formatCtx(hit.model.maxTokens)} out
      </span>,
    )
  }
  if (hit.model.toolCall) {
    pills.push(
      <span key="tools" className={m('hit-tag hit-tag--accent')}>
        tools
      </span>,
    )
  }
  if (hit.model.input.includes('image')) {
    pills.push(
      <span key="vision" className="hit-tag">
        vision
      </span>,
    )
  }
  if (hit.model.input.includes('audio') && !hit.model.input.includes('tts')) {
    pills.push(
      <span key="aud-in" className="hit-tag">
        audio in
      </span>,
    )
  }
  if (hit.model.output) {
    for (const out of hit.model.output) {
      if (out === 'text' || out === 'embedding') continue
      pills.push(
        <span key={`out-${out}`} className={m('hit-tag hit-tag--accent')}>
          {out}
        </span>,
      )
    }
  }
  const idLine = `${hit.providerId}/${hit.model.id}`
  return (
    <div
      className={m(`hit-card hit-card--provider${active ? ' is-previewing' : ''}`)}
      style={{ '--row-delay': rowDelay(delay) } as React.CSSProperties}
      onClick={() => { onOpen(hit) }}
      role="button"
      tabIndex={0}
      aria-current={active || undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(hit)
        }
      }}
      aria-label={`预览 ${hit.providerId}/${hit.model.id}`}
    >
      {/* Brand icon rides bare (no chip); the generic fallback glyph keeps
          the neutral chip behind it so it stays visible on the row. */}
      {hit.icon ? (
        <span className="hit-card-icon hit-card-icon--bare" aria-hidden>
          <ProviderIcon icon={hit.icon} name={hit.providerName} color={hit.iconColor} size={28} />
        </span>
      ) : (
        <span className="hit-card-icon hit-card-icon--bare" aria-hidden>
          <Icon name="nav-models" size={24} />
        </span>
      )}
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{hit.model.name}</span>
          <span className="hit-card-byline" title={idLine}>
            {idLine}
          </span>
        </div>
        {pills.length > 0 ? <div className="hit-card-tags">{pills}</div> : null}
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source" title={hit.baseUrl}>
          {hit.baseUrl}
        </span>
        {/* The row opens the preview; this pill is the direct pick
            affordance (stopPropagation keeps it single-fire). */}
        <button
          type="button"
          className={m('hit-card-install-btn')}
          onClick={(e) => {
            e.stopPropagation()
            onPick?.(hit)
          }}
        >
          添加
        </button>
      </div>
    </div>
  )
})

// ── Skill/MCP card (install-based) ──────────────────────────────────
// memo'd — same rationale as ProviderHitCard: keystrokes must not
// re-render mounted hit cards. Market-listing row: gradient tile with
// the entry's initial | name + "author · ★ installs" byline + clamped
// description + trust/transport pills | source + install pill (or the
// green ✓ Installed state) on the right rail. The row opens the full
// preview; the install pill keeps its direct action.
const HubHitCard = memo(function HubHitCard({
  hit,
  kind,
  registryName,
  installed,
  installing,
  justInstalled,
  active,
  error,
  onInstall,
  onOpen,
  delay,
}: {
  hit: RegistryHit
  kind: 'skill' | 'mcp'
  registryName: string
  installed: boolean
  installing: boolean
  justInstalled: boolean
  active: boolean
  error?: string
  onInstall: (hit: RegistryHit) => Promise<void>
  onOpen: (hit: RegistryHit) => void
  delay: number
}): React.JSX.Element {
  const skill = isSkill(kind)
  const installable = skill || !!hit.spec
  // Skill hub ids are owner/repo/slug — the leading segment reads as the
  // author. MCP hits have no author, so the byline cites the registry.
  const author = skill ? hit.id.split('/')[0] : ''
  const byline = skill ? (hit.installs ? `${author} · ★ ${hit.installs.toLocaleString()}` : author) : registryName
  return (
    <div
      className={`hit-card${installed ? ' is-installed' : ''}${installing ? ' is-connecting' : ''}${justInstalled ? ' is-just-installed' : ''}${active ? ' is-previewing' : ''}`}
      style={{ '--row-delay': rowDelay(delay) } as React.CSSProperties}
      onClick={() => { onOpen(hit) }}
      role="button"
      tabIndex={0}
      aria-current={active || undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(hit)
        }
      }}
      aria-label={`预览 ${hit.name}`}
    >
      <span className="hit-card-icon" aria-hidden>
        {tileInitial(hit.name)}
      </span>
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{hit.name}</span>
          <span className="hit-card-byline" title={byline}>
            {byline}
          </span>
        </div>
        {/* MCP hits carry a prose description; skill hits only have their
            owner/repo/slug id, shown mono + single-line in its place. */}
        {skill ? (
          <div className="hit-card-desc hit-card-desc--id" title={hit.id}>
            {hit.id}
          </div>
        ) : hit.description ? (
          <div className="hit-card-desc">{hit.description}</div>
        ) : null}
        {hit.transport || hit.trust === 'trusted' || hit.trust === 'builtin' ? (
          <div className="hit-card-tags">
            {!skill && hit.transport ? <span className={m('hit-tag hit-tag--accent')}>{hit.transport}</span> : null}
            {hit.trust === 'trusted' ? (
              <span className="hit-tag" title="trusted source">
                ✓ trusted
              </span>
            ) : hit.trust === 'builtin' ? (
              <span className="hit-tag" title="built-in source">
                ★ builtin
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source" title={registryName}>
          {registryName}
        </span>
        {installed ? (
          <span className="hit-card-installed">
            <Icon name="check" size={13} /> Installed
          </span>
        ) : installable ? (
          <button
            type="button"
            className={m('hit-card-install-btn')}
            onClick={(e) => {
              e.stopPropagation()
              void onInstall(hit)
            }}
            disabled={installing}
          >
            {installing ? '…' : '安装'}
          </button>
        ) : (
          <span className={m('hit-card-unresolvable')} title="此 server 的 manifest 无法自动解析，请改用手动添加">
            需手动配置
          </span>
        )}
      </div>
      {error ? (
        <div className={m('hit-card-error')} title={error}>
          × {error}
        </div>
      ) : null}
    </div>
  )
})
