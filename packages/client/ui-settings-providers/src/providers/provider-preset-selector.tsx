// ProviderPresetSelector — cc-switch's quick-fill preset grid, ported to the
// add-provider dialog. Rendered at the top of the form in custom mode only.
// Selecting a preset fills the whole form (name, baseUrl, api, icon,
// category, websiteUrl, models) via onPresetChange; the category is derived
// from the preset exactly like cc-switch's useProviderCategory — never a
// manual field. Search (Ctrl/Cmd+F) + sort (original / A-Z) mirror cc-switch's
// ProviderPresetSelector header.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProviderPresetItem } from '@lucky/providers/presets.js'
import { Icon, AdaptiveGridSkeleton, Skeleton, SearchInput } from '@lucky/ui-primitives'
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { providerPresets } from '@lucky/client-runtime/apis/providers.js'
import { useT, type Translate } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

/** One preset row of `providers.providerPresets` — the backend's own type. */
export type ProviderPreset = ProviderPresetItem

type SortMode = 'original' | 'name'

/** Per-category hint line — cc-switch's getCategoryHint vocabulary, with the
 *  official hint adapted to lucky (no browser-login flow). */
export const CATEGORY_HINTS: Record<string, string> = {
  official: 'categoryHint.official',
  cn_official: 'categoryHint.cn_official',
  cloud_provider: 'categoryHint.cloud_provider',
  aggregator: 'categoryHint.aggregator',
  third_party: 'categoryHint.third_party',
  custom: 'categoryHint.custom',
  omo: 'categoryHint.omo',
  'omo-slim': 'categoryHint.omo-slim',
}

export function categoryHint(category: string | undefined, fallbackKey: string, t: Translate): string {
  return t((category && CATEGORY_HINTS[category]) || fallbackKey)
}

/** One real preset row: 26px glyph + 6px padding + 1px border each side, plus
 *  the grid's 6px gap. The placeholder must use the same number or its rows
 *  drift out of step with the loaded grid. */
const PRESET_ROW_PX = 46

interface ProviderPresetSelectorProps {
  /** 'custom' when the custom/blank entry is selected, a preset id otherwise. */
  selectedPresetId: string | null
  /** Current derived category — drives the hint line. */
  category?: string
  /** Called with the preset id and, for non-custom picks, the full preset so
   *  the caller can fill the form without re-fetching. */
  onPresetChange: (presetId: string, preset?: ProviderPreset) => void
}

export function ProviderPresetSelector({
  selectedPresetId,
  category,
  onPresetChange,
}: ProviderPresetSelectorProps): React.JSX.Element {
  const t = useT(NS)
  const [presets, setPresets] = useState<ProviderPreset[] | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>('original')
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    void providerPresets()
      .then((ps) => {
        if (!cancelled) setPresets(Array.isArray(ps) ? ps : [])
      })
      .catch(() => {
        if (!cancelled) setPresets([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Click outside closes the search (cc-switch parity with its Popover).
  useEffect(() => {
    if (!searchOpen) return
    const handle = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setSearchOpen(false)
        setSearchQuery('')
      }
    }
    document.addEventListener('mousedown', handle)
    return () => { document.removeEventListener('mousedown', handle) }
  }, [searchOpen])

  // Ctrl/Cmd+F opens search — capture + stopPropagation so the provider
  // list's own Ctrl+F and the browser's never fire underneath.
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        e.stopPropagation()
        setSearchOpen(true)
      }
    }
    globalThis.addEventListener('keydown', handle, true)
    return () => { globalThis.removeEventListener('keydown', handle, true) }
  }, [])

  const visible = useMemo(() => {
    if (!presets) return null
    const q = searchQuery.trim().toLowerCase()
    let list = presets
    if (q) {
      list = list.filter(p => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
    }
    if (sortMode === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name))
    return list
  }, [presets, searchQuery, sortMode])

  return (
    <div ref={containerRef} className={sc('provider-preset')}>
      <div className={sc('provider-preset-head')}>
        <span className={sc('provider-preset-label')}>{t('presetSelector.label')}</span>
        {searchOpen ? (
          <SearchInput
            className={sc('provider-preset-search-input')}
            size="sm"
            placeholder={t('presetSelector.searchPlaceholder')}
            aria-label={t('presetSelector.searchAria')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('')
                setSearchOpen(false)
              }
            }}
            autoFocus
          />
        ) : null}
        {/* Search stays behind the icon — clicking it reveals the input
            (cc-switch's search toggle). */}
        <button
          type="button"
          className={sc(`provider-preset-tool${searchOpen || searchQuery.trim() ? ' is-on' : ''}`)}
          onClick={() => {
            setSearchOpen(v => !v)
            if (searchOpen) setSearchQuery('')
          }}
          title={t('presetSelector.searchTitle')}
          aria-label={t('presetSelector.searchAria')}
        >
          <Icon name="search" size={15} />
        </button>
        <button
          type="button"
          className={sc(`provider-preset-tool${sortMode === 'name' ? ' is-on' : ''}`)}
          onClick={() => { setSortMode(m => (m === 'original' ? 'name' : 'original')) }}
          title={sortMode === 'name' ? t('presetSelector.sortOriginal') : t('presetSelector.sortName')}
          aria-label={t('presetSelector.sortAria')}
        >
          <Icon name="arrow-up" size={13} />
        </button>
      </div>

      {presets === null ? (
        <AdaptiveGridSkeleton
          className={sc('provider-preset-grid')}
          itemClassName={`${sc('provider-preset-btn')} is-skeleton`}
          rowHeight={PRESET_ROW_PX}
          min={6}
          staggerMs={40}
          label={t('presetSelector.loading')}
          renderItem={i => (
            <>
              <Skeleton variant="circle" height={26} delay={i * 40} />
              <Skeleton height={11} width="70%" delay={i * 40 + 30} />
            </>
          )}
        />
      ) : (
        <div className={sc('provider-preset-grid')}>
          <button
            type="button"
            className={sc(`provider-preset-btn${selectedPresetId === 'custom' ? ' is-selected' : ''}`)}
            onClick={() => { onPresetChange('custom') }}
          >
            <span className={sc('provider-preset-btn-glyph')} aria-hidden />
            <span className={sc('provider-preset-btn-name')}>{t('presetSelector.custom')}</span>
          </button>
          {presets.length === 0 ? (
            <span className={sc('provider-preset-empty')} role="status">{t('presetSelector.empty')}</span>
          ) : visible && visible.length === 0 ? (
            <span className={sc('provider-preset-empty')} role="status">{t('presetSelector.noMatch')}</span>
          ) : null}
          {visible
            ? visible.map(p => (
              <button
                key={p.id}
                type="button"
                className={sc(`provider-preset-btn${selectedPresetId === p.id ? ' is-selected' : ''}`)}
                onClick={() => { onPresetChange(p.id, p) }}
                title={categoryHint(p.category, 'categoryHint.presetFallback', t)}
              >
                <span className={sc('provider-preset-btn-glyph')} aria-hidden>
                  <ProviderIcon icon={p.icon} iconUrl={p.iconUrl} name={p.name} color={p.iconColor} size={24} />
                </span>
                <span className={sc('provider-preset-btn-name')}>{p.name}</span>
              </button>
            ))
            : null}
        </div>
      )}

      <p className={sc('provider-preset-hint')}>{categoryHint(category, 'categoryHint.presetFallback', t)}</p>
    </div>
  )
}
