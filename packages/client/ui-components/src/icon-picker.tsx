// Searchable brand-icon grid over provider sources' locally extracted icon
// catalog (cc-switch plugin); no icon registry is bundled in the client.
// Selected slug supports controlled (`value`) / uncontrolled (`defaultValue`).

import { useMemo, useState } from 'react'
import {
  AdaptiveGridSkeleton,
  SearchInput,
  Skeleton,
  useControllableState,
} from '@lucky/ui-primitives'
import type { ProviderIconOption } from '@lucky/contracts/types.js'
import { ProviderIcon } from './provider-icon'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import styles from './icon-picker.module.css'

export interface IconPickerProps {
  /** Icons offered by the local provider sources (GET /providers/icons). */
  icons: readonly ProviderIconOption[]
  /** Controlled selected icon slug. Omit for uncontrolled usage with `defaultValue`. */
  value?: string
  defaultValue?: string
  onValueChange?: (icon: string, iconUrl?: string) => void
  /** Tint applied to the preview icons. */
  color?: string
  loading?: boolean
  disabled?: boolean
  /** Grid density: `md` (26px previews, default) or `sm`. */
  size?: 'sm' | 'md'
  id?: string
}

export function IconPicker({
  icons,
  value,
  defaultValue,
  onValueChange,
  color,
  loading = false,
  disabled = false,
  size = 'md',
  id,
}: IconPickerProps): React.JSX.Element {
  const t = useT(NS)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: (next) => {
      const picked = icons.find(icon => icon.id === next)
      onValueChange?.(next, picked?.iconUrl)
    },
  })

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return icons
    return icons.filter(icon =>
      `${icon.id} ${icon.name} ${(icon.keywords ?? []).join(' ')}`.toLowerCase().includes(q))
  }, [icons, query])

  const previewSize = size === 'sm' ? 20 : 26

  return (
    <div className={`icon-picker${size === 'sm' ? ' is-sm' : ''}`} id={id} aria-busy={loading || undefined}>
      <SearchInput
        value={query}
        onValueChange={setQuery}
        placeholder={t('iconPicker.placeholder')}
        aria-label={t('iconPicker.searchAria')}
        disabled={disabled}
        loading={loading}
      />
      {icons.length === 0 && loading ? (
        <AdaptiveGridSkeleton
          className="icon-picker-grid"
          itemClassName={`icon-picker-cell is-skeleton ${styles.skeletonCell}`}
          rowHeight={previewSize + 32}
          min={8}
          staggerMs={25}
          label={t('iconPicker.loading')}
          renderItem={i => (
            <>
              <Skeleton variant="circle" height={previewSize} width={previewSize} delay={i * 25} />
              <Skeleton height={8} width="64%" delay={i * 25 + 20} />
            </>
          )}
        />
      ) : icons.length === 0 ? (
        <div className="icon-picker-empty" role="status">{t('iconPicker.empty')}</div>
      ) : (
        <div className="icon-picker-grid" role="listbox" aria-label={t('iconPicker.listAria')}>
          {filtered.map((icon) => {
            const isSelected = selected === icon.id
            return (
              <button
                key={icon.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={disabled}
                className={`icon-picker-cell${isSelected ? ' is-selected' : ''}`}
                onClick={() => { setSelected(icon.id) }}
                title={icon.name || icon.id}
              >
                <ProviderIcon
                  iconUrl={icon.iconUrl}
                  icon={icon.id}
                  name={icon.name || icon.id}
                  size={previewSize}
                  color={color ?? icon.defaultColor}
                />
                <span className="icon-picker-cell-name">{icon.name || icon.id}</span>
              </button>
            )
          })}
        </div>
      )}
      {icons.length > 0 && filtered.length === 0 ? (
        <div className="icon-picker-empty" role="status">{t('iconPicker.noMatch')}</div>
      ) : null}
    </div>
  )
}
