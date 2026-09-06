// Searchable brand-icon grid — cc-switch port (`src/components/IconPicker.tsx`),
// restyled on the local primitives. Renders every registry icon; the search
// box filters via the metadata keywords (name / displayName / keyword hits).

import { useMemo, useState } from 'react';
import { TextInput } from '@renderer/ui/primitives';
import { iconList } from '@renderer/icons/extracted';
import { searchIcons, getIconMetadata } from '@renderer/icons/extracted/metadata';
import { ProviderIcon } from './provider-icon';

export interface IconPickerProps {
  /** Currently selected icon name. */
  value?: string;
  onValueChange: (icon: string) => void;
  /** Tint applied to the preview icons. */
  color?: string;
}

export function IconPicker({ value, onValueChange, color }: IconPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim();
    return q ? searchIcons(q) : iconList;
  }, [query]);

  return (
    <div className="icon-picker">
      <TextInput
        value={query}
        onChange={setQuery}
        placeholder="搜索图标 — anthropic, deepseek, qwen…"
        aria-label="搜索图标"
      />
      <div className="icon-picker-grid" role="listbox" aria-label="选择图标">
        {filtered.map((iconName) => {
          const meta = getIconMetadata(iconName);
          const isSelected = value === iconName;
          return (
            <button
              key={iconName}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`icon-picker-cell${isSelected ? ' is-selected' : ''}`}
              onClick={() => onValueChange(iconName)}
              title={meta?.displayName || iconName}
            >
              <ProviderIcon icon={iconName} name={iconName} size={26} color={color} />
              <span className="icon-picker-cell-name">{meta?.displayName || iconName}</span>
            </button>
          );
        })}
      </div>
      {filtered.length === 0 ? <div className="icon-picker-empty">未找到匹配的图标</div> : null}
    </div>
  );
}
