// Searchable brand-icon grid over provider sources' locally extracted icon
// catalog (cc-switch plugin); no icon registry is bundled in the client.

import { useMemo, useState } from 'react'
import { TextInput } from '@lucky/ui-primitives'
import type { ProviderIconOption } from '@lucky/contracts/types.js'
import { ProviderIcon } from './provider-icon'

export interface IconPickerProps {
  /** Icons offered by the local provider sources (GET /providers/icons). */
  icons: readonly ProviderIconOption[]
  /** Currently selected icon slug. */
  value?: string
  onValueChange: (icon: string, iconUrl?: string) => void
  /** Tint applied to the preview icons. */
  color?: string
  loading?: boolean
}

export function IconPicker({ icons, value, onValueChange, color, loading = false }: IconPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return icons
    return icons.filter(icon =>
      `${icon.id} ${icon.name} ${(icon.keywords ?? []).join(' ')}`.toLowerCase().includes(q))
  }, [icons, query])

  return (
    <div className="icon-picker">
      <TextInput
        value={query}
        onChange={setQuery}
        placeholder="搜索图标 — 来自本机 cc-switch 图标库"
        aria-label="搜索图标"
      />
      {icons.length === 0 ? (
        <div className="icon-picker-empty">
          {loading ? '正在读取本机 cc-switch 图标…' : '未检测到本机 cc-switch 图标库'}
        </div>
      ) : (
        <div className="icon-picker-grid" role="listbox" aria-label="选择图标">
          {filtered.map((icon) => {
            const isSelected = value === icon.id
            return (
              <button
                key={icon.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`icon-picker-cell${isSelected ? ' is-selected' : ''}`}
                onClick={() => { onValueChange(icon.id, icon.iconUrl) }}
                title={icon.name || icon.id}
              >
                <ProviderIcon
                  iconUrl={icon.iconUrl}
                  icon={icon.id}
                  name={icon.name || icon.id}
                  size={26}
                  color={color ?? icon.defaultColor}
                />
                <span className="icon-picker-cell-name">{icon.name || icon.id}</span>
              </button>
            )
          })}
        </div>
      )}
      {icons.length > 0 && filtered.length === 0 ? <div className="icon-picker-empty">未找到匹配的图标</div> : null}
    </div>
  )
}
