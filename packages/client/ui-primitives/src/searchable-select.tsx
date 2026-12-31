// SearchableSelect — public primitive. Single-select combobox with a
// built-in search box, controlled (`value`) / uncontrolled (`defaultValue`)
// selection and controlled/uncontrolled open state via the shared cell.
//
// Trigger click + Arrow / Enter / Escape keyboard navigation, outside click,
// loading/empty/no-results states, ARIA combobox/listbox wiring and IME-safe
// input handling are built in.

import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from './icon'
import { LoadingIndicator } from './loading-indicator'
import { useControllableState } from './use-controllable-state'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

export interface SearchableSelectOption {
  id: string
  label?: string
  meta?: string
  disabled?: boolean
}

export interface SearchableSelectProps {
  /** Trigger button label (e.g. "添加身体部位反应"). */
  triggerLabel: React.ReactNode
  triggerIcon?: React.ReactNode
  /** Available options. Pass `[]` to show the empty state. */
  options: readonly SearchableSelectOption[]
  /** Controlled selected option id. Omit for uncontrolled usage with `defaultValue`. */
  value?: string | null
  defaultValue?: string | null
  /** Called with the picked option id. */
  onValueChange?: (id: string) => void
  /** Currently-used ids — excluded from the list. */
  selectedIds?: ReadonlySet<string>
  /** Empty-state copy when options is empty. */
  emptyText?: string
  /** Placeholder for the search box. */
  searchPlaceholder?: string
  /** Disable the trigger + search. */
  disabled?: boolean
  /** Show a loading row instead of the option list. */
  loading?: boolean
  loadingText?: string
  /** Trigger density (`sm` 28px / `md` 36px). */
  size?: 'sm' | 'md'
  /** Controlled open state. Omit for uncontrolled usage with `defaultOpen`. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** Trigger button id (for an external label). */
  id?: string
  invalid?: boolean
  'aria-describedby'?: string
}

export function SearchableSelect({
  triggerLabel,
  triggerIcon = <Icon name="plus-circle" size={13} />,
  options,
  value,
  defaultValue = null,
  onValueChange,
  selectedIds,
  emptyText,
  searchPlaceholder,
  disabled = false,
  loading = false,
  loadingText,
  size = 'md',
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  id,
  invalid = false,
  'aria-describedby': ariaDescribedBy,
}: SearchableSelectProps): React.JSX.Element {
  const t = useT(NS)
  const [selected, setSelected] = useControllableState<string | null>({
    value,
    defaultValue,
    onChange: (next) => { if (next !== null) onValueChange?.(next) },
  })
  const [open, setOpen] = useControllableState<boolean>({
    value: openProp,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const [filter, setFilter] = useState('')
  const [highlight, setHighlight] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const listId = useId()
  const triggerId = id ?? `${listId}-trigger`
  const optionId = (i: number): string => `${listId}-opt-${i}`

  // Filter on every change. Selected ids and the current value stay pickable.
  const filtered = options.filter((o) => {
    if (selectedIds?.has(o.id)) return false
    if (!filter.trim()) return true
    const haystack = (o.label ?? o.id).toLowerCase()
    return haystack.includes(filter.toLowerCase())
  })

  function close(refocus = false): void {
    setOpen(false)
    setFilter('')
    setHighlight(0)
    if (refocus) {
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
  }

  function openPanel(): void {
    if (disabled) return
    setFilter('')
    setHighlight(0)
    setOpen(true)
  }

  useEffect(() => {
    setHighlight(h => Math.min(Math.max(h, 0), Math.max(filtered.length - 1, 0)))
  }, [filtered.length])

  // Reset transient filter when closed (including controlled closes).
  useEffect(() => {
    if (open) return
    setFilter('')
    setHighlight(0)
  }, [open])

  // Auto-focus the search input when the panel opens.
  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(() => searchRef.current?.focus())
    return () => { cancelAnimationFrame(raf) }
  }, [open])

  // Keep the keyboard-highlighted option visible in a long list.
  useEffect(() => {
    if (!open) return
    const root = rootRef.current
    if (!root) return
    const el = root.querySelectorAll<HTMLElement>('.ss-item').item(highlight) as HTMLElement | null
    if (el) el.scrollIntoView({ block: 'nearest' })
  }, [open, highlight, filtered.length])

  // Click outside closes the panel.
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent): void {
      if (rootRef.current?.contains(e.target as Node | null)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('mousedown', onDown) }
  }, [open])

  // Escape closes from anywhere inside the open panel and returns focus.
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent): void {
      if (e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open])

  function pick(optionIdValue: string): void {
    setSelected(optionIdValue)
    close(true)
  }

  function nextEnabled(from: number, direction: 1 | -1): number {
    for (let i = from + direction; i >= 0 && i < filtered.length; i += direction) {
      if (!filtered[i].disabled) return i
    }
    return from
  }

  return (
    <div
      ref={rootRef}
      className={`ss-root${size === 'sm' ? ' is-sm' : ''}`}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`ss-trigger${open ? ' is-open' : ''}${invalid ? ' is-invalid' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid || undefined}
        onClick={() => {
          if (disabled) return
          if (open) {
            close()
            return
          }
          openPanel()
        }}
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
              role="combobox"
              aria-label={searchPlaceholder ?? t('searchableSelect.searchPlaceholder')}
              aria-expanded={open}
              aria-controls={listId}
              aria-activedescendant={filtered.at(highlight) ? optionId(highlight) : undefined}
              value={filter}
              onChange={(e) => {
                setFilter(e.currentTarget.value)
                setHighlight(0)
              }}
              placeholder={searchPlaceholder ?? t('searchableSelect.searchPlaceholder')}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  e.stopPropagation()
                  setHighlight(h => nextEnabled(h, 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  e.stopPropagation()
                  setHighlight(h => nextEnabled(h, -1))
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  const pick_ = filtered.at(highlight)
                  if (pick_ && !pick_.disabled) pick(pick_.id)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  close(true)
                } else if (e.key === 'Tab') {
                  close(false)
                }
              }}
            />
          </div>

          {loading ? (
            <div className="ss-empty" role="status">
              <span className="ui-loading-inline">
                <LoadingIndicator size={12} />
                {loadingText ?? t('searchableSelect.loading')}
              </span>
            </div>
          ) : options.length === 0 ? (
            <div className="ss-empty">{emptyText ?? t('searchableSelect.empty')}</div>
          ) : filtered.length === 0 ? (
            <div className="ss-empty">
              {filter ? t('searchableSelect.noMatch', { filter }) : t('searchableSelect.empty')}
            </div>
          ) : (
            <div className="ss-list" id={listId} role="listbox" aria-labelledby={triggerId}>
              {filtered.map((o, i) => (
                <button
                  key={o.id}
                  id={optionId(i)}
                  type="button"
                  role="option"
                  aria-selected={o.id === selected}
                  aria-disabled={o.disabled || undefined}
                  className={`ss-item${i === highlight ? ' is-highlight' : ''}${o.id === selected ? ' is-selected' : ''}`}
                  onClick={() => { pick(o.id) }}
                  onMouseEnter={() => { setHighlight(i) }}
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
  )
}
