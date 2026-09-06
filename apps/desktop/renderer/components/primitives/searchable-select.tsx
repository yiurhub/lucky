// SearchableSelect — public primitive. Single-select combobox with a
// built-in search box. Used wherever the user needs to pick from a
// model-driven list (Live2D parts, motion groups, expression names)
// without typing free text.
//
// Listens for the trigger click + Arrow / Enter / Escape keyboard
// navigation. Renders empty / loading / no-results states with the
// same `psn-…` family so it can sit inside the persona editor or
// any other settings form.

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@renderer/ui/components/icon';

export interface SearchableSelectOption {
  id: string;
  label?: string;
  meta?: string;
  disabled?: boolean;
}

interface SearchableSelectProps {
  /** Trigger button label (e.g. "添加身体部位反应"). */
  triggerLabel: React.ReactNode;
  triggerIcon?: React.ReactNode;
  /** Available options. Pass `[]` to show the empty state. */
  options: SearchableSelectOption[];
  /** Currently-selected ids — rendered as disabled in the list. */
  selectedIds?: ReadonlySet<string>;
  /** Empty-state copy when options is empty. */
  emptyText?: string;
  /** Placeholder for the search box. */
  searchPlaceholder?: string;
  /** Called when the user picks an option. */
  onPick: (id: string) => void;
  /** Disable the trigger + search. */
  disabled?: boolean;
}

export function SearchableSelect({
  triggerLabel,
  triggerIcon = <Icon name="plus-circle" size={13} />,
  options,
  selectedIds,
  emptyText = '没有可用项',
  searchPlaceholder = '搜索…',
  onPick,
  disabled = false,
}: SearchableSelectProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [highlight, setHighlight] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Filter on every change. Reset highlight to keep keyboard nav sane.
  const filtered = options.filter((o) => {
    if (selectedIds?.has(o.id)) return false;
    if (!filter.trim()) return true;
    const haystack = (o.label ?? o.id).toLowerCase();
    return haystack.includes(filter.toLowerCase());
  });
  useEffect(() => {
    if (highlight >= filtered.length) setHighlight(0);
  }, [filtered.length, highlight]);

  // Auto-focus the search input when the panel opens.
  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => searchRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [open]);

  function pick(id: string): void {
    onPick(id);
    setOpen(false);
    setFilter('');
  }

  return (
    <div className="ss-root">
      <button
        type="button"
        className={`ss-trigger${open ? ' is-open' : ''}`}
        onClick={() => setOpen(!open)}
        disabled={disabled}
      >
        {triggerIcon}
        <span>{triggerLabel}</span>
        <Icon name={open ? 'chevron-down' : 'arrow-right'} size={11} />
      </button>

      {open ? (
        <div className="ss-panel">
          <div className="ss-search">
            <Icon name="arrow-right" size={11} />
            <input
              ref={searchRef}
              type="text"
              value={filter}
              onChange={(e) => {
                setFilter(e.currentTarget.value);
                setHighlight(0);
              }}
              placeholder={searchPlaceholder}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHighlight((h) => Math.min(h + 1, filtered.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHighlight((h) => Math.max(h - 1, 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const pick_ = filtered[highlight];
                  if (pick_) pick(pick_.id);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setOpen(false);
                  setFilter('');
                }
              }}
            />
          </div>

          {options.length === 0 ? (
            <div className="ss-empty">{emptyText}</div>
          ) : filtered.length === 0 ? (
            <div className="ss-empty">{filter ? `没有匹配「${filter}」` : '没有可用项'}</div>
          ) : (
            <div className="ss-list">
              {filtered.map((o, i) => (
                <button
                  key={o.id}
                  type="button"
                  className={`ss-item${i === highlight ? ' is-highlight' : ''}`}
                  onClick={() => pick(o.id)}
                  onMouseEnter={() => setHighlight(i)}
                  disabled={o.disabled}
                  title={o.id}
                >
                  <span className="ss-item-id">{o.label ?? o.id}</span>
                  {o.meta ? <span className="ss-item-meta">{o.meta}</span> : null}
                  <Icon name="arrow-up-right" size={10} />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
