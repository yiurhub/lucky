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

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EmptyState, AdaptiveGridSkeleton, Button, Icon, SearchInput } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import { ListArtwork } from './list-artwork'
import { useUIActions } from '@lucky/client-runtime/stores/ui-store.js'
import type { RegistryHit, RegistrySource, McpInstallSpec, SearchSourceError } from '@lucky/contracts/types.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { SourcesModal } from './sources-modal'
import { PreviewModal, formatCtx, type PreviewHit } from './hub-preview'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay } from '@lucky/ui-settings/tools/shared.js'
import { errorMessage, localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { addMcpServer, searchMcp, mcpSources } from '@lucky/client-runtime/apis/mcp.js'
import { providerCatalog, providerSources } from '@lucky/client-runtime/apis/providers.js'
import { installSkill, searchSkills, skillSources, checkSkillUpdates, updateSkill, deriveSkillUpstream } from '@lucky/client-runtime/apis/skills.js'
import type { CatalogHit } from '@lucky/ui-settings/tools/shared.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
export type { CatalogHit } from '@lucky/ui-settings/tools/shared.js'

const m = makeScoped(css)

/** Inline three-dot pulse for text statuses; keeps the label on the same
 *  baseline as the surrounding meta copy. */
function LoadingDots(): React.JSX.Element {
  return (
    <span className={m('ui-loading-dots')} aria-hidden="true">
      <i /><i /><i />
    </span>
  )
}

// ── Props ───────────────────────────────────────────────────────────
/** One installed skill row the search surface matches hits against. */
export interface InstalledSkillRef {
  name: string
  source: string
  upstream?: { id: string }
}

interface HubSearchProps {
  kind: 'skill' | 'mcp' | 'provider'
  placeholder: string
  /** skill/mcp: installed identifiers for INSTALLED badge. Not used in provider mode. */
  installedKeys?: Set<string>
  /** skill: installed rows with provenance — lets a hit match its exact
   *  upstream id and check for updates. */
  installedSkills?: readonly InstalledSkillRef[]
  /** skill/mcp: called after a successful install. Receives the installed
   *  item's name so the caller can refresh its installed list. */
  onInstalled?: (installedKey?: string) => void
  /** skill: called after a successful upstream update. */
  onUpdated?: (name: string) => void
  /** skill: prompt suggestion chips. */
  prompts?: readonly string[]
  /** provider: called when a catalog hit is picked. */
  onPick?: (hit: CatalogHit) => void
  /** Fires whenever the search view takes / releases the section:
   *  true while a query is live (hit rows or the direct-install card
   *  are showing), false once the query is cleared. Hosts hide their
   *  installed list while true so the results replace it. */
  onActiveChange?: (active: boolean) => void
}

// ── Helpers ─────────────────────────────────────────────────────────
const DEBOUNCE_MS = 300
const MIN_QUERY_LEN = 2
const PAGE_SIZE = 60
/** Progressive-reveal chunk: results mount CHUNK cards per frame instead
 *  of one wall of 60 — the first paint stays small and cheap. */
const REVEAL_CHUNK = 16

const isProvider = (kind: string): boolean => kind === 'provider'
const isSkill = (kind: string): boolean => kind === 'skill'

function searchHub(kind: 'skill' | 'mcp', q: string) {
  return kind === 'skill' ? searchSkills(q) : searchMcp(q)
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

// ── Component ───────────────────────────────────────────────────────
export function HubSearch({
  kind,
  placeholder,
  installedKeys,
  installedSkills,
  onInstalled,
  onUpdated,
  prompts,
  onPick,
  onActiveChange,
}: HubSearchProps): React.JSX.Element {
  const t = useT(NS)
  const provider = isProvider(kind)
  const { toast } = useUIActions()

  // Search
  const [query, setQuery] = useState('')
  const trimmedQuery = query.trim()
  const [hits, setHits] = useState<RegistryHit[] | CatalogHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [sourceErrors, setSourceErrors] = useState<SearchSourceError[]>([])
  const [providerError, setProviderError] = useState<string | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  // Progressive reveal — how many hits are currently mounted (see
  // REVEAL_CHUNK). Kept in a ref so the sentinel callback reads/writes
  // without racing React state.
  const [rendered, setRendered] = useState(0)
  const renderedRef = useRef(0)
  const hitsLengthRef = useRef(0)

  // Provider-only: pagination + source tabs
  const [total, setTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const loadingMoreRef = useRef(false)
  const [sourceId, setSourceId] = useState('')
  const epochRef = useRef(0)
  const seenRetryRef = useRef(0)
  const pageRef = useRef({ query: '', sourceId: '' })
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  // Skill/MCP-only: install flow
  const [installing, setInstalling] = useState<string | null>(null)
  const [installError, setInstallError] = useState<{ id: string; msg: string } | null>(null)
  const [installedLocal, setInstalledLocal] = useState<Set<string>>(new Set())
  const [justInstalled, setJustInstalled] = useState<string | null>(null)
  // Skill-only: update state for installed hits, filled asynchronously once
  // results land so the list never waits on upstream fetches.
  const [skillUpdates, setSkillUpdates] = useState<Record<string, boolean | undefined>>({})
  const [skillCheckErrors, setSkillCheckErrors] = useState<Record<string, string>>({})
  const [skillUpdateError, setSkillUpdateError] = useState<string | null>(null)
  const [updating, setUpdating] = useState<string | null>(null)

  // Row-click preview — one full-detail modal for whichever hit row was
  // opened. Provider rows flip from pick-on-click to preview-then-pick:
  // the preview's 添加 hands the same CatalogHit to the existing onPick.
  const [previewHit, setPreviewHit] = useState<PreviewHit | null>(null)
  const openPreview = useCallback((hit: PreviewHit) => { setPreviewHit(hit) }, [])
  const queryRef = useRef(query)
  queryRef.current = query

  // Shared
  const [manageOpen, setManageOpen] = useState(false)
  const [sources, setSources] = useState<RegistrySource[]>([])
  // An empty source list is also the state of a registry with nothing
  // enabled — the zone meta must not tell the user to go enable one while
  // the read is still in flight.
  const [sourcesLoaded, setSourcesLoaded] = useState(false)
  const [sourcesError, setSourcesError] = useState<string | null>(null)

  // ── Sources fetch ─────────────────────────────────────────────────
  const loadSources = useCallback(async (isCancelled?: () => boolean): Promise<RegistrySource[]> => {
    try {
      const s = provider ? await providerSources() : isSkill(kind) ? await skillSources() : await mcpSources()
      if (isCancelled?.()) return []
      const arr = Array.isArray(s) ? s : []
      setSources(arr)
      setSourcesError(null)
      if (provider) {
        setSourceId(prev => (arr.length > 0 && !arr.some(x => x.id === prev) ? arr[0].id : prev))
      }
      return arr
    } catch (e) {
      if (isCancelled?.()) return []
      setSources([])
      setSourcesError(e instanceof Error ? errorMessage(e) : String(e))
      return []
    } finally {
      if (!isCancelled?.()) setSourcesLoaded(true)
    }
  }, [provider, kind])

  useEffect(() => {
    let cancelled = false
    setSourcesLoaded(false)
    void loadSources(() => cancelled)
    return () => {
      cancelled = true
    }
  }, [loadSources])

  // ── Provider: fetch one page ──────────────────────────────────────
  const fetchPage = useCallback(async (offset: number, qText: string, srcId: string): Promise<void> => {
    if (offset > 0) {
      if (loadingMoreRef.current) return
      loadingMoreRef.current = true
      setLoadingMore(true)
    } else {
      setSearching(true)
    }
    const epoch = epochRef.current
    try {
      const r = await providerCatalog(qText, srcId, { limit: PAGE_SIZE, offset })
      if (epoch !== epochRef.current) return
      if (!r) {
        if (offset === 0) {
          setHits([])
          hitsLengthRef.current = 0
          setTotal(null)
        }
        setProviderError(t('hub.backendNoResponse'))
        return
      }
      const page = Array.isArray(r.results) ? r.results : []
      if (offset === 0) {
        pageRef.current = { query: qText, sourceId: srcId }
        hitsLengthRef.current = page.length
        setHits(page)
        setTotal(typeof r.total === 'number' ? r.total : page.length)
      } else {
        if (pageRef.current.query !== qText || pageRef.current.sourceId !== srcId) return
        hitsLengthRef.current += page.length
        if (page.length === 0) {
          // No more rows even if the earlier total promised some — stop the
          // sentinel from re-fetching an empty tail forever.
          setTotal(hitsLengthRef.current)
        } else {
          setHits(prev => [...((prev ?? []) as CatalogHit[]), ...page])
          if (typeof r.total === 'number') setTotal(r.total)
        }
      }
      setProviderError(r.error ?? null)
    } catch (e) {
      if (epoch !== epochRef.current) return
      const message = e instanceof Error ? errorMessage(e) : String(e)
      setProviderError(message)
      if (offset === 0) {
        setHits([])
        hitsLengthRef.current = 0
        setTotal(null)
      }
    } finally {
      if (epoch === epochRef.current) {
        if (offset === 0) setSearching(false)
        else {
          loadingMoreRef.current = false
          setLoadingMore(false)
        }
      } else if (offset > 0) {
        loadingMoreRef.current = false
      }
    }
  }, [t])

  // ── Debounced search ──────────────────────────────────────────────
  const directInstall = !provider && isSkill(kind) && /\//.test(trimmedQuery) && trimmedQuery.length > MIN_QUERY_LEN
  const canSearch =
    trimmedQuery.length >= MIN_QUERY_LEN
    && !directInstall
    && (!provider || sourceId !== '')

  useEffect(() => {
    const q = query.trim()
    const direct = !provider && isSkill(kind) && /\//.test(q) && q.length > MIN_QUERY_LEN
    const eligible = q.length >= MIN_QUERY_LEN && !direct && (!provider || sourceId !== '')
    // Every effect run invalidates the previous request (stale responses are
    // dropped by epoch) and clears any debounce / pagination timer state.
    const epoch = ++epochRef.current
    const immediate = retryTick !== seenRetryRef.current
    seenRetryRef.current = retryTick
    loadingMoreRef.current = false
    setLoadingMore(false)
    if (!eligible) {
      hitsLengthRef.current = 0
      setHits(null)
      setSearching(false)
      setSourceErrors([])
      setProviderError(null)
      if (provider) {
        setTotal(null)
        pageRef.current = { query: '', sourceId: '' }
      }
      return
    }
    // Keep the previous list mounted while the next query debounces/loads;
    // only stale error state is cleared and the panel marked busy.
    setSourceErrors([])
    setProviderError(null)
    setSearching(true)
    if (provider) setTotal(null)
    const delay = immediate ? 0 : DEBOUNCE_MS
    const timer = window.setTimeout(() => {
      if (epoch !== epochRef.current) return
      if (provider) {
        void fetchPage(0, q, sourceId)
        return
      }
      void (async () => {
        try {
          const r = await searchHub(kind as 'skill' | 'mcp', q)
          if (epoch !== epochRef.current) return
          if (!r) {
            setHits([])
            hitsLengthRef.current = 0
            setSourceErrors([{
              registryId: 'backend',
              source: t('hub.backendSource'),
              message: t('hub.searchFailedNoResponse'),
            }])
            setSearching(false)
            return
          }
          const results = Array.isArray(r.results) ? r.results : []
          const errors = Array.isArray(r.errors) ? r.errors : []
          hitsLengthRef.current = results.length
          setHits(results)
          setSourceErrors(errors)
          setSearching(false)
        } catch (e) {
          if (epoch !== epochRef.current) return
          setHits([])
          hitsLengthRef.current = 0
          setSourceErrors([{
            registryId: 'backend',
            source: t('hub.backendSource'),
            message: t('hub.searchFailed', { message: e instanceof Error ? errorMessage(e) : String(e) }),
          }])
          setSearching(false)
        }
      })()
    }, delay)
    return () => {
      window.clearTimeout(timer)
      if (epochRef.current === epoch) epochRef.current++
    }
  }, [query, kind, provider, sourceId, retryTick, fetchPage, t])

  // ── Progressive reveal ─────────────────────────────────────────────
  // While a new query debounces, previous results stay mounted (rendered
  // = 0 renders the full old list — typing never blanks the panel). When
  // fresh hits land, only the first CHUNK mounts; deeper rows mount via
  // the scroll sentinel below. Steady-state DOM stays bounded to ~2
  // viewports no matter how many hits the registry returns.
  useEffect(() => {
    renderedRef.current = 0
    setRendered(0)
  }, [trimmedQuery, kind])

  useEffect(() => {
    const totalHits = hits ? hits.length : 0
    const next = Math.max(renderedRef.current, Math.min(REVEAL_CHUNK, totalHits))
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
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || searching) return
        const totalHits = hits ? hits.length : 0
        if (renderedRef.current <= 0 || renderedRef.current >= totalHits) return
        renderedRef.current = Math.min(totalHits, renderedRef.current + REVEAL_CHUNK)
        setRendered(renderedRef.current)
      },
      { rootMargin: '0px 0px 400px 0px' },
    )
    io.observe(el)
    return () => { io.disconnect() }
  }, [hits, searching, provider])

  // ── Provider: infinite scroll ─────────────────────────────────────
  const hasMore =
    provider
    && !searching
    && !providerError
    && total !== null
    && hits !== null
    && hits.length < total
    && pageRef.current.query === trimmedQuery
    && pageRef.current.sourceId === sourceId
  useEffect(() => {
    if (!provider) return
    const el = sentinelRef.current
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return
    const q = trimmedQuery
    if (!q || !sourceId) return
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries.at(0)
        if (!e?.isIntersecting || loadingMoreRef.current) return
        if (pageRef.current.query !== q || pageRef.current.sourceId !== sourceId) return
        void fetchPage(hits.length, q, sourceId)
      },
      { rootMargin: '0px 0px 400px 0px' },
    )
    io.observe(el)
    return () => { io.disconnect() }
  }, [provider, hasMore, hits, searching, loadingMore, trimmedQuery, sourceId, fetchPage, providerError])

  // ── Skill/MCP: install ────────────────────────────────────────────
  const installedSkillOf = useCallback(
    (hit: RegistryHit): InstalledSkillRef | undefined =>
      installedSkills?.find((s) => {
        const upstream = deriveSkillUpstream(s)
        return (upstream?.id !== undefined && upstream.id === hit.id) || `${s.source}/${s.name}` === hit.id
      }),
    [installedSkills],
  )

  // Check matched installed hits for upstream changes once the results are
  // showing; the rows stay interactive while the check is in flight. The
  // primitive key keeps the effect from rerunning when the host re-renders.
  const matchedSkillNames = useMemo(() => {
    if (!isSkill(kind) || installedSkills === undefined || hits === null) return ''
    const names = new Set<string>()
    for (const h of hits as RegistryHit[]) {
      const s = installedSkillOf(h)
      if (s !== undefined && deriveSkillUpstream(s) !== undefined) names.add(s.name)
    }
    return [...names].sort().join('\n')
  }, [kind, hits, installedSkills, installedSkillOf])

  useEffect(() => {
    if (matchedSkillNames === '') return
    let cancelled = false
    setSkillUpdateError(null)
    void checkSkillUpdates(matchedSkillNames.split('\n'))
      .then((statuses) => {
        if (cancelled) return
        const next: Record<string, boolean> = {}
        const errors: Record<string, string> = {}
        for (const [name, status] of Object.entries(statuses)) {
          next[name] = Boolean(status?.updateAvailable)
          if (status?.error) errors[name] = status.error
        }
        setSkillUpdates(next)
        setSkillCheckErrors(errors)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setSkillUpdates({})
        setSkillCheckErrors({})
        setSkillUpdateError(e instanceof Error ? errorMessage(e) : String(e))
      })
    return () => { cancelled = true }
  }, [matchedSkillNames])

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
            setInstallError({ id: hit.id, msg: r.data.error ?? t('hub.savedConnectFailed') })
          }
        } else return
        setInstalledLocal(prev => new Set(prev).add(hit.id))
        setJustInstalled(hit.id)
        window.setTimeout(() => { setJustInstalled(cur => (cur === hit.id ? null : cur)) }, 1300)
        if (connected) toast(t('hub.installedToast', { name: hit.name }), 2600, undefined, 'success')
        // The backend write and catalog invalidation resolve before this call,
        // so the caller refreshes its installed list once.
        onInstalled(hit.name)
      } catch (e) {
        setInstallError({ id: hit.id, msg: e instanceof Error ? errorMessage(e) : String(e) })
      } finally {
        setInstalling(null)
      }
    },
    [kind, installing, onInstalled, toast, t],
  )

  const updateHit = useCallback(async (hit: RegistryHit): Promise<void> => {
    const skill = installedSkillOf(hit)
    if (!skill || updating) return
    setUpdating(hit.id)
    setInstallError(null)
    try {
      const r = await updateSkill(skill.name)
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      setSkillUpdates(prev => ({ ...prev, [skill.name]: false }))
      setJustInstalled(hit.id)
      window.setTimeout(() => { setJustInstalled(cur => (cur === hit.id ? null : cur)) }, 1300)
      toast(t('hub.updatedToast', { name: hit.name }), 2600, undefined, 'success')
      onUpdated?.(skill.name)
    } catch (e) {
      setInstallError({ id: hit.id, msg: e instanceof Error ? errorMessage(e) : String(e) })
    } finally {
      setUpdating(null)
    }
  }, [installedSkillOf, updating, onUpdated, toast, t])

  const clearSearch = useCallback(() => {
    epochRef.current++
    loadingMoreRef.current = false
    hitsLengthRef.current = 0
    setQuery('')
    setHits(null)
    setSearching(false)
    setSourceErrors([])
    setProviderError(null)
    setTotal(null)
    setLoadingMore(false)
  }, [])

  const retry = useCallback(() => { setRetryTick(t => t + 1) }, [])

  async function installDirect(): Promise<void> {
    const source = query.trim()
    if (!source || !onInstalled || installing) return
    setInstalling(source)
    try {
      await installSkill({ source })
      // Only reset if the user is still looking at the same direct-install
      // query; a newer search typed meanwhile must not be wiped.
      if (queryRef.current.trim() === source) clearSearch()
      toast(t('hub.installedToast', { name: source }), 2600, undefined, 'success')
      onInstalled()
    } catch (e) {
      toast(t('hub.installFailed', { message: localizedError(e) }), 4000)
    } finally {
      setInstalling(null)
    }
  }

  // ── Derived ───────────────────────────────────────────────────────
  const visibleHits = useMemo(
    () =>
      hits && kind === 'mcp'
        ? [...new Map((hits as RegistryHit[]).map(h => [`${h.registryId}:${h.id}`, h])).values()]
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
  const hasQuery = trimmedQuery.length > 0
  const tooShort = hasQuery && trimmedQuery.length < MIN_QUERY_LEN
  const sourceName = sources.find(s => s.id === sourceId)?.name ?? ''
  const resultsCount = visibleHits?.length ?? 0
  const loading = searching || (canSearch && hits === null && sourceErrors.length === 0 && providerError === null)
  const failedIds = useMemo(() => new Set(sourceErrors.map(e => e.registryId)), [sourceErrors])
  const fatalError = sourceErrors.some(e => e.registryId === 'backend')
  const allSourcesFailed =
    sourceErrors.length > 0
    && resultsCount === 0
    && (fatalError || !sourcesLoaded || sources.length === 0 || sources.every(s => failedIds.has(s.id)))
  const sourceErrorText = sourceErrors.map(e => e.message).join(t('hub.errorSeparator'))

  const providerCount =
    hits && total !== null
      ? hits.length < total
        ? t('hub.countOfTotal', { shown: hits.length, total })
        : t('hub.countTotal', { total })
      : hits
        ? t('hub.count', { n: hits.length })
        : ''

  // Preview install state mirrors the hit card's computation, so the
  // modal's button flips to 已安装 in step with the card behind it.
  const openKey = previewHit ? hitKey(previewHit) : null
  const previewReg = previewHit && 'registryId' in previewHit ? previewHit : null
  const skillUpdateAvailable = (hit: RegistryHit): boolean => {
    if (!isSkill(kind)) return false
    const s = installedSkillOf(hit)
    return s !== undefined && Boolean(skillUpdates[s.name])
  }
  const skillCheckErrorCount = Object.keys(skillCheckErrors).length
  const skillCheckNotice = skillUpdateError
    ?? (skillCheckErrorCount > 0
      ? Object.entries(skillCheckErrors).map(([name, err]) => `${name}: ${err}`).join('; ')
      : null)
  const previewInstalled = previewReg
    ? (isSkill(kind)
      ? installedSkillOf(previewReg) !== undefined || (installedKeys?.has(previewReg.id) ?? false)
      : mcpInstalled(previewReg, installedKeys ?? new Set())) || installedLocal.has(previewReg.id)
    : false
  const previewUpdateAvailable = previewReg !== null && skillUpdateAvailable(previewReg)

  // Report section ownership — hosts hide their installed list while the
  // search view (hit rows or the direct-install card) is showing.
  useEffect(() => {
    onActiveChange?.(hasQuery)
  }, [hasQuery, onActiveChange])

  const liveMessage = !hasQuery
    ? ''
    : tooShort
      ? t('hub.minChars')
      : loading
        ? t('hub.searching')
        : provider
          ? providerError
            ? t('hub.searchFailed', { message: providerError })
            : resultsCount > 0
              ? t('hub.foundResults', { count: resultsCount })
              : !sourcesLoaded
                ? t('hub.loadingSources')
                : sources.length === 0
                  ? t('hub.noSources')
                  : t('hub.noMatch')
          : allSourcesFailed
            ? t('hub.searchFailed', { message: sourceErrorText })
            : resultsCount > 0
              ? sourceErrors.length > 0
                ? t('hub.foundResultsWithFailed', { count: resultsCount, failed: sourceErrors.length })
                : t('hub.foundResults', { count: resultsCount })
              : t('hub.noMatch')

  const retryButton = (
    <button type="button" className={m('skills-search-retry')} onClick={retry}>
      {t('hub.retry')}
    </button>
  )

  return (
    <div className={m(`skills-search${hasQuery ? ' is-results' : ''}`)} aria-busy={loading}>
      <span className={m('skills-search-live')} role="status" aria-live="polite">{liveMessage}</span>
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

      {/* Shared: search bar (system SearchInput) */}
      <SearchInput
        className={m('skills-search-control')}
        value={query}
        onValueChange={setQuery}
        placeholder={placeholder}
        aria-label={placeholder}
        loading={loading}
        clearLabel={t('hub.clearSearch')}
        onClear={clearSearch}
        onKeyDown={
          !provider && isSkill(kind)
            ? (e) => {
              if (e.key === 'Enter' && directInstall) void installDirect()
            }
            : undefined
        }
        actions={(
          <Button
            variant="ghost"
            iconOnly
            size="sm"
            className={m('skills-search-gear')}
            onClick={() => { setManageOpen(true) }}
            title={t('hub.sourcesManage')}
            aria-label={t('hub.sourcesManageAria')}
          >
            <Icon name="settings" size={14} />
          </Button>
        )}
      />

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
            <span className="skills-zone-eyebrow">{t('hub.directInstallEyebrow')}</span>
            <span className="skills-zone-meta">{t('hub.directInstallMeta')}</span>
          </div>
          <div className="hit-list">
            <div className={`hit-card${installing === trimmedQuery ? ' is-connecting' : ''}`}>
              <span className="hit-card-icon hit-card-icon--artwork" aria-hidden>
                <ListArtwork kind="search" />
              </span>
              <div className="hit-card-info">
                <div className="hit-card-name-line">
                  <span className="hit-card-name">{trimmedQuery}</span>
                  <span className="hit-card-byline">{t('hub.directInstallByline')}</span>
                </div>
                <div className="hit-card-desc hit-card-desc--id" title={trimmedQuery}>
                  {t('hub.directInstallHint')}
                </div>
              </div>
              <div className="hit-card-actions">
                <span className="hit-card-source">{t('hub.hubSource')}</span>
                <button
                  type="button"
                  className={m('hit-card-install-btn')}
                  onClick={() => void installDirect()}
                  disabled={installing !== null}
                  aria-busy={installing === trimmedQuery || undefined}
                >
                  {installing === trimmedQuery ? (
                    <span className="ui-loading-inline">
                      <LoadingDots />
                      {t('preview.installing')}
                    </span>
                  ) : t('hub.installPlus')}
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
                  ? t('hub.catalogWithSource', { source: sourceName.toUpperCase() })
                  : t('hub.catalog')
                : isSkill(kind)
                  ? t('hub.hubResults')
                  : t('hub.registryResults')}
            </span>
            {/* Slot: meta */}
            <span className="skills-zone-meta">
              {tooShort ? null : loading ? (
                <span className="ui-loading-inline">
                  <LoadingDots />
                  {resultsCount > 0 ? t('hub.matchingUpdating', { count: resultsCount }) : t('hub.searching')}
                </span>
              ) : provider ? (
                providerError ? (
                  <span className={m('is-error')}>{t('hub.sourceUnreachable')}</span>
                ) : !sourcesLoaded ? (
                  <span className="ui-loading-inline">
                    <LoadingDots />
                    {t('common.loading')}
                  </span>
                ) : sources.length === 0 ? (
                  <span className={m('is-error')}>
                    {sourcesError ? t('hub.sourcesLoadFailed') : t('hub.noSourcesGear')}
                  </span>
                ) : (
                  providerCount
                )
              ) : sourceErrors.length > 0 ? (
                resultsCount > 0 ? (
                  t('hub.matchingWithFailed', { count: resultsCount, failed: sourceErrors.length })
                ) : (
                  <span className={m('is-error')}>{t('hub.sourceUnreachable')}</span>
                )
              ) : !sourcesLoaded ? (
                <span className="ui-loading-inline">
                  <LoadingDots />
                  {t('common.loading')}
                </span>
              ) : sources.length === 0 ? (
                <span className={m('is-error')}>
                  {sourcesError ? t('hub.sourcesLoadFailed') : t('hub.noSourcesGear')}
                </span>
              ) : visibleHits ? (
                t('hub.matchingWithSources', { count: resultsCount, sources: sources.length })
              ) : null}
            </span>
            {skillCheckNotice ? (
              <span role="status" title={skillCheckNotice}>
                <Tag tone="outline">
                  {skillUpdateError
                    ? t('skills.updateCheckFailedShort')
                    : t('skills.updateCheckFailedCount', { count: skillCheckErrorCount })}
                </Tag>
              </span>
            ) : null}
          </div>

          {/* Partial-source warning — keep the usable hits, flag the failed source */}
          {!loading && sourceErrors.length > 0 && !allSourcesFailed ? (
            <div className={m('skills-search-error')} role="alert">
              <Icon name="alert-triangle" size={13} />
              <span className={m('skills-search-error-text')}>{sourceErrorText}</span>
              {retryButton}
            </div>
          ) : null}
          {!loading && providerError && resultsCount > 0 ? (
            <div className={m('skills-search-error')} role="alert">
              <Icon name="alert-triangle" size={13} />
              <span className={m('skills-search-error-text')}>{providerError}</span>
              {retryButton}
            </div>
          ) : null}

          {/* Prompt: below the 2-char search minimum */}
          {tooShort ? (
            <EmptyState variant="empty" title={t('hub.minChars')} hint={t('hub.continueTypingHint')} />
          ) : /* Skeleton: debouncing/searching with no results to keep */
            loading && resultsCount === 0 ? (
              <AdaptiveGridSkeleton
                variant="row"
                rowHeight={CARD_ROW_PX}
                staggerMs={ROW_STAGGER_MS}
                min={2}
              />
            ) : allSourcesFailed ? (
              <EmptyState
                variant="error"
                title={fatalError ? t('hub.searchFailedTitle') : t('hub.sourcesUnreachable')}
                hint={sourceErrorText}
                action={{ label: t('hub.retry'), onClick: retry }}
              />
            ) : provider && providerError && resultsCount === 0 ? (
              <EmptyState
                variant="error"
                title={t('hub.sourcesUnreachable')}
                hint={providerError}
                action={{ label: t('hub.retry'), onClick: retry }}
              />
            ) : resultsCount === 0 && !sourcesLoaded ? (
              <EmptyState variant="loading" title={t('hub.loadingSources')} hint={t('hub.pleaseWait')} />
            ) : resultsCount === 0 && sources.length === 0 ? (
              <EmptyState
                variant="empty"
                title={sourcesError ? t('hub.sourcesLoadFailed') : t('hub.noSources')}
                hint={sourcesError ?? t('hub.noSourcesHint')}
                {...(sourcesError
                  ? { action: { label: t('hub.retry'), onClick: () => { setSourcesLoaded(false); void loadSources() } } }
                  : {})}
              />
            ) : resultsCount === 0 ? (
              <EmptyState
                variant="empty"
                title={t('hub.noMatch')}
                hint={t('hub.noMatchKindHint', {
                  kind: provider ? t('hub.kindModel') : isSkill(kind) ? t('hub.kindSkill') : t('hub.kindServer'),
                })}
              />
            ) : shownHits && shownHits.length > 0 ? (
              <div
                className={`hit-list${loading ? ` ${m('skills-search-stale')}` : ''}`}
                aria-busy={loading || undefined}
              >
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
                        (isSkill(kind)
                          ? installedSkillOf(h) !== undefined || (installedKeys?.has(h.id) ?? false)
                          : mcpInstalled(h, installedKeys ?? new Set())) ||
                        installedLocal.has(h.id)
                      }
                      updateAvailable={skillUpdateAvailable(h)}
                      updating={updating === h.id}
                      installing={installing === h.id}
                      justInstalled={justInstalled === h.id}
                      active={openKey === hitKey(h)}
                      error={installError?.id === h.id ? installError.msg : undefined}
                      onInstall={installHit}
                      onUpdate={updateHit}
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
                    <span className={m('skills-search-more')} role="status">
                      <span className="ui-loading-inline">
                        <LoadingDots />
                        {t('hub.loadingMore')}
                      </span>
                    </span>
                  ) : moreLocal ? (
                    <span className={m('skills-search-more')}>{t('hub.scrollMore')}</span>
                  ) : provider && hasMore ? null : !loading && (hits?.length ?? 0) > REVEAL_CHUNK ? (
                    <span className={m('skills-search-more')}>{t('hub.endOfList')}</span>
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
          // Reload sources after the manage modal closes; if the user changed
          // the enabled set, re-run the live query against it.
          void loadSources().then(() => { setRetryTick(t => t + 1) })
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
          updateAvailable={previewUpdateAvailable}
          installing={previewReg !== null && installing === previewReg.id}
          updating={previewReg !== null && updating === previewReg.id}
          onInstall={provider ? undefined : installHit}
          onUpdate={provider ? undefined : updateHit}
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
  const t = useT(NS)
  const pills: React.JSX.Element[] = []
  if (hit.model.contextWindow) {
    pills.push(
      <Tag key="ctx" tone="outline">
        {formatCtx(hit.model.contextWindow)} ctx
      </Tag>,
    )
  }
  if (hit.model.maxTokens) {
    pills.push(
      <Tag key="out" tone="outline">
        {formatCtx(hit.model.maxTokens)} out
      </Tag>,
    )
  }
  if (hit.model.toolCall) {
    pills.push(
      <Tag key="tools" tone="info">
        tools
      </Tag>,
    )
  }
  if (hit.model.input.includes('image')) {
    pills.push(
      <Tag key="vision" tone="outline">
        vision
      </Tag>,
    )
  }
  if (hit.model.input.includes('audio') && !hit.model.input.includes('tts')) {
    pills.push(
      <Tag key="aud-in" tone="outline">
        audio in
      </Tag>,
    )
  }
  if (hit.model.output) {
    for (const out of hit.model.output) {
      if (out === 'text' || out === 'embedding') continue
      pills.push(
        <Tag key={`out-${out}`} tone="info">
          {out}
        </Tag>,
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
      aria-label={t('hub.previewAria', { name: `${hit.providerId}/${hit.model.id}` })}
    >
      {/* Brand icon rides bare (no chip); the generic fallback glyph keeps
          the neutral chip behind it so it stays visible on the row. */}
      {hit.icon || hit.iconUrl ? (
        <span className="hit-card-icon hit-card-icon--bare" aria-hidden>
          <ProviderIcon icon={hit.icon} iconUrl={hit.iconUrl} name={hit.providerName} color={hit.iconColor} size={28} />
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
          {t('hub.add')}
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
  updateAvailable,
  updating,
  installing,
  justInstalled,
  active,
  error,
  onInstall,
  onUpdate,
  onOpen,
  delay,
}: {
  hit: RegistryHit
  kind: 'skill' | 'mcp'
  registryName: string
  installed: boolean
  updateAvailable: boolean
  updating: boolean
  installing: boolean
  justInstalled: boolean
  active: boolean
  error?: string
  onInstall: (hit: RegistryHit) => Promise<void>
  onUpdate: (hit: RegistryHit) => Promise<void>
  onOpen: (hit: RegistryHit) => void
  delay: number
}): React.JSX.Element {
  const t = useT(NS)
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
      aria-label={t('hub.previewAria', { name: hit.name })}
    >
      <span className="hit-card-icon hit-card-icon--artwork" aria-hidden>
        <ListArtwork kind={isSkill(kind) ? 'skill' : 'mcp'} />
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
            {!skill && hit.transport ? <Tag tone="info">{hit.transport}</Tag> : null}
            {hit.trust === 'trusted' ? (
              <span title={t('hub.trustedSource')}>
                <Tag tone="outline" className={m('tag-gap')}><Icon name="check" size={12} /> {t('hub.trusted')}</Tag>
              </span>
            ) : hit.trust === 'builtin' ? (
              <span title={t('hub.builtinSource')}>
                <Tag tone="outline" className={m('tag-gap')}><Icon name="sparkles" size={12} /> {t('hub.builtin')}</Tag>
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
          updateAvailable ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              disabled={updating}
              onClick={(e) => {
                e.stopPropagation()
                void onUpdate(hit)
              }}
              title={t('skills.updateNamed', { name: hit.name })}
              aria-label={t('skills.updateNamed', { name: hit.name })}
            >
              <span className={m(`skills-update-glyph${updating ? ' is-updating' : ''}`)} aria-hidden="true">
                <Icon name="download" size={14} />
              </span>
            </Button>
          ) : (
            <span className="hit-card-installed">
              <Icon name="check" size={13} /> {t('preview.installed')}
            </span>
          )
        ) : installable ? (
          <button
            type="button"
            className={m('hit-card-install-btn')}
            onClick={(e) => {
              e.stopPropagation()
              void onInstall(hit)
            }}
            disabled={installing}
            aria-busy={installing || undefined}
          >
            {installing ? (
              <span className="ui-loading-inline">
                <LoadingDots />
                {t('preview.installing')}
              </span>
            ) : t('hub.install')}
          </button>
        ) : (
          <span className={m('hit-card-unresolvable')} title={t('hub.manualConfigHint')}>
            {t('hub.manualConfig')}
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
