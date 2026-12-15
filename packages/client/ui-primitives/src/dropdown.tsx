// Popover-style dropdown: trigger button opens a floating list
// panel portalled to `document.body` so it's never clipped by an
// ancestor's overflow/transform or a low z-index. Position is
// computed on open and re-tracked while open: the panel follows the
// trigger on scroll/resize, and closes once the trigger scrolls
// fully out of view.
//
// `searchable` puts the filter input inside the trigger (tags + input
// in multi mode, input-only in single mode). The panel is pure items.

import {
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

export interface DropdownItem<V extends string = string> {
  value: V
  label: string
  hint?: ReactNode
  sub?: string
  /** Leading icon (dsh icon set), rendered in both the trigger and the panel item. */
  icon?: ReactNode
}

export interface DropdownProps<V extends string = string> {
  value: V
  items: DropdownItem<V>[]
  onChange: (v: V) => void
  label?: string
  placeholder?: string
  trailing?: ReactNode
  compact?: boolean
  /** Form-field face (dsh field geometry: border-l2 hairline, r8, 32px)
   *  instead of the borderless filter pill. The one place that face lives —
   *  a panel never restyles the trigger itself. */
  field?: boolean
  block?: boolean
  disabled?: boolean
  /** Filter input inside the trigger. */
  searchable?: boolean
  searchPlaceholder?: string
  /** Multi-select: tags in trigger + checkboxes in panel. */
  multi?: boolean
  values?: string[]
  onToggle?: (v: string) => void
  /** Max visible tags before collapsing into "+N". Default 3. */
  maxTags?: number
  /** In multi mode, allow Enter to add the typed text as a custom value
   *  even if it doesn't match any item. */
  allowCustom?: boolean
  /** Element Plus `fitInputWidth` semantics: pin the panel to the trigger's
   *  exact width. Off by default — the panel floors at the trigger width
   *  (`min-width`) and grows to fit its content. */
  fitInputWidth?: boolean
  /** Horizontal anchoring: 'start' (default) aligns the panel's left edge
   *  with the trigger; 'end' aligns its right edge (Element Plus placement
   *  `bottom-end`). A panel that would overflow the viewport right edge
   *  flips to 'end' on its own. */
  align?: 'start' | 'end'
}

interface PanelPos {
  top: number
  left: number
  /** Trigger width — the panel's floor (`min-width`), Element Plus default. */
  minWidth: number
  /** Exact width, set only when `fitInputWidth` is on. */
  width?: number
  openUp: boolean
}

export function Dropdown<V extends string = string>({
  value,
  items,
  onChange,
  label,
  placeholder,
  trailing,
  compact,
  field,
  block,
  disabled,
  searchable = false,
  searchPlaceholder: _searchPlaceholder = '搜索…',
  multi = false,
  values,
  onToggle,
  maxTags = 3,
  allowCustom = false,
  fitInputWidth = false,
  align = 'start',
}: DropdownProps<V>): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [highlight, setHighlight] = useState(0)
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const [pos, setPos] = useState<PanelPos | null>(null)
  const active = items.find(it => it.value === value)
  const selectedSet = multi ? new Set(values ?? []) : null

  const filtered =
    searchable && filter.trim()
      ? items.filter(
        it =>
          it.label.toLowerCase().includes(filter.toLowerCase()) ||
            it.value.toLowerCase().includes(filter.toLowerCase()),
      )
      : items

  function recompute(): void {
    const el = triggerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    // The panel isn't mounted at compute time (we run once, on open),
    // so estimate from item count. Cap at the CSS `max-height` (280px)
    // so a long list still flips correctly when it would clip.
    const measured = panelRef.current?.getBoundingClientRect().height || Math.min(items.length * 32 + 12, 280)
    const margin = 8
    const spaceBelow = window.innerHeight - r.bottom - margin
    const spaceAbove = r.top - margin
    const openUp =
      spaceBelow < measured && spaceAbove >= measured
        ? true
        : spaceAbove >= measured && spaceAbove > spaceBelow
          ? true
          : false
    // Clamp against the width the panel will actually occupy: the trigger
    // when pinned, otherwise its own (already mounted) or content floor.
    const panelWidth = fitInputWidth
      ? r.width
      : (panelRef.current?.getBoundingClientRect().width ?? Math.max(r.width, 240))
    // Right-anchor when asked or when left-anchoring would spill past the
    // viewport's right edge (Element Plus popper overflow flip).
    const rightAlign = align === 'end' || r.left + panelWidth > window.innerWidth - margin
    const left = rightAlign
      ? Math.max(margin, Math.min(r.right - panelWidth, window.innerWidth - panelWidth - margin))
      : Math.min(r.left, Math.max(margin, window.innerWidth - panelWidth - margin))
    setPos({
      top: openUp ? r.top - margin : r.bottom + margin,
      left,
      minWidth: r.width,
      ...(fitInputWidth ? { width: r.width } : {}),
      openUp,
    })
  }
  useLayoutEffect(() => {
    if (open) recompute()
  }, [open, fitInputWidth, align])
  // Once the panel mounts, re-measure its real height/width so a content-sized
  // panel clamps and flips against what it actually occupies.
  const positioned = pos !== null
  useLayoutEffect(() => {
    if (open && positioned) recompute()
    // Re-run only when the panel transitions into existence, never on every
    // pos state write (that would loop).
  }, [open, positioned])

  /** Coalesce rapid scroll/resize into one reposition per animation frame. */
  function scheduleRecompute(): void {
    if (rafRef.current != null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      recompute()
    })
  }

  // Keep the panel glued to the trigger while open. `scroll` doesn't
  // bubble, so capture at window to catch scrolls inside any ancestor;
  // reposition on resize too. Close once the trigger leaves the viewport.
  useEffect(() => {
    if (!open) return
    function track(): void {
      const r = triggerRef.current?.getBoundingClientRect()
      if (r && (r.bottom <= 0 || r.top >= window.innerHeight)) {
        setOpen(false)
        return
      }
      scheduleRecompute()
    }
    window.addEventListener('scroll', track, true)
    window.addEventListener('resize', track)
    return () => {
      window.removeEventListener('scroll', track, true)
      window.removeEventListener('resize', track)
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [open])

  useEffect(() => {
    setHighlight(0)
  }, [filter])

  // Focus the trigger input when the panel opens.
  useEffect(() => {
    if (open && searchable) {
      requestAnimationFrame(() => inputRef.current?.focus())
      setFilter('')
    }
  }, [open, searchable])

  // Click-outside + Escape to close.
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent): void {
      const t = e.target as Node | null
      if (triggerRef.current?.contains(t)) return
      if (panelRef.current?.contains(t)) return
      setOpen(false)
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function openAndFocus(): void {
    if (disabled) return
    setOpen(true)
    if (searchable) requestAnimationFrame(() => inputRef.current?.focus())
  }

  function handleKeyDown(e: React.KeyboardEvent): void {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault()
        openAndFocus()
        return
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight(h => Math.min(h + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight(h => Math.max(h - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const pick = filtered.at(highlight)
      if (pick) {
        if (multi && onToggle) {
          onToggle(pick.value)
          setFilter('')
        } else {
          onChange(pick.value)
          setOpen(false)
        }
      } else if (multi && allowCustom && filter.trim() && onToggle) {
        onToggle(filter.trim())
        setFilter('')
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const panel =
    open && pos
      ? createPortal(
        <div
          ref={panelRef}
          className={`ui-dropdown-panel${pos.openUp ? ' is-open-up' : ''}`}
          role="listbox"
          style={{
            ...(pos.openUp ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
            left: pos.left,
            ...(pos.width !== undefined ? { width: pos.width } : {}),
            minWidth: pos.minWidth,
            maxWidth: 'calc(100vw - 16px)',
            position: 'fixed',
          }}
        >
          {filtered.length === 0 ? (
            <div className="ui-dropdown-empty">{searchable && filter ? `没有匹配「${filter}」` : '无可选项'}</div>
          ) : (
            filtered.map((it, i) => {
              const isActive = multi ? (selectedSet?.has(it.value) ?? false) : it.value === value
              const isHL = i === highlight
              return (
                <button
                  key={it.value}
                  type="button"
                  className={`ui-dropdown-item${isActive ? ' is-active' : ''}${isHL ? ' is-highlight' : ''}`}
                  onClick={() => {
                    if (multi && onToggle) {
                      onToggle(it.value)
                      setFilter('')
                    } else {
                      onChange(it.value)
                      setOpen(false)
                    }
                  }}
                  onMouseEnter={() => { setHighlight(i) }}
                  role="option"
                  aria-selected={isActive}
                >
                  {multi ? (
                    <span className={`ui-dropdown-check${isActive ? ' is-checked' : ''}`}>
                      {isActive ? (
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                          <path
                            d="M2.5 6.5 L5 9 L9.5 3.5"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : null}
                    </span>
                  ) : null}
                  {it.icon ? (
                    <span className="ui-dropdown-item-icon">
                      {isValidElement(it.icon)
                        ? cloneElement(it.icon as ReactElement<{ size?: number }>, { size: 14 })
                        : it.icon}
                    </span>
                  ) : null}
                  <span className="ui-dropdown-item-label">
                    <span className="ui-dropdown-item-name">{it.label}</span>
                    {it.sub ? <span className="ui-dropdown-item-sub">{it.sub}</span> : null}
                  </span>
                  {it.hint != null ? <span className="ui-dropdown-item-hint">{it.hint}</span> : null}
                </button>
              )
            })
          )}
        </div>,
        document.body,
      )
      : null

  // ---- Trigger content ----
  const showInput = searchable
  const tagList = multi && values ? values : []
  const hasTags = tagList.length > 0
  const showPlaceholder = !hasTags && !filter && !(multi ? false : !!active)
  const visibleTags = tagList.slice(0, maxTags)
  const overflowCount = tagList.length - visibleTags.length

  // Backspace on empty input removes the last tag.
  function handleInputKeyDown(e: React.KeyboardEvent): void {
    if (e.key === 'Backspace' && filter === '' && tagList.length > 0) {
      e.preventDefault()
      onToggle?.(tagList[tagList.length - 1])
    }
    handleKeyDown(e)
  }

  const triggerInner = (
    <>
      <div className="ui-dropdown-tags">
        {visibleTags.map((v) => {
          const it = items.find(i => i.value === v)
          return (
            <span key={v} className="ui-dropdown-tag">
              <span className="ui-dropdown-tag-label">{it?.label ?? v}</span>
              <span
                className="ui-dropdown-tag-x"
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onToggle?.(v)
                }}
              >
                ×
              </span>
            </span>
          )
        })}
        {overflowCount > 0 ? <span className="ui-dropdown-tag is-overflow">+{overflowCount}</span> : null}
      </div>
      {showInput ? (
        <input
          ref={inputRef}
          className="ui-dropdown-input"
          type="text"
          value={open ? filter : multi ? '' : (active?.label ?? value)}
          onChange={(e) => {
            setFilter(e.currentTarget.value)
            if (!open) setOpen(true)
          }}
          onFocus={() => {
            if (!open) openAndFocus()
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={showPlaceholder ? (placeholder ?? '—') : ''}
          disabled={disabled}
        />
      ) : (
        <span className="ui-dropdown-value">
          {!multi && active ? (
            <>
              {active.icon ? (
                <span className="ui-dropdown-value-icon">
                  {isValidElement(active.icon)
                    ? cloneElement(active.icon as ReactElement<{ size?: number }>, { size: 12 })
                    : active.icon}
                </span>
              ) : null}
              <span className="ui-dropdown-value-label">{active.label}</span>
              {active.sub ? <span className="ui-dropdown-value-sub">{active.sub}</span> : null}
            </>
          ) : !multi && value ? (
            <span className="ui-dropdown-value-label">{value}</span>
          ) : showPlaceholder ? (
            <span className="ui-dropdown-placeholder">{placeholder ?? '—'}</span>
          ) : null}
        </span>
      )}
      <span className="ui-dropdown-trailing">
        {trailing}
        <svg className="ui-dropdown-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path
            d="M2 4 L5 7 L8 4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </>
  )

  return (
    <div
      className={`ui-dropdown${compact ? ' is-compact' : ''}${field ? ' is-field' : ''}${block ? ' is-block' : ''}${open ? ' is-open' : ''}${searchable ? ' is-searchable' : ''}`}
    >
      {label ? <span className="ui-dropdown-label">{label}</span> : null}
      {searchable ? (
        <div
          ref={triggerRef}
          className={`ui-dropdown-trigger${multi ? ' is-multi' : ''}`}
          onClick={() => {
            if (!disabled && !open) openAndFocus()
          }}
          onKeyDown={!showInput ? handleKeyDown : undefined}
          tabIndex={showInput ? undefined : 0}
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {triggerInner}
        </div>
      ) : (
        <button
          ref={triggerRef as React.RefObject<HTMLButtonElement>}
          type="button"
          className={`ui-dropdown-trigger${multi ? ' is-multi' : ''}`}
          onClick={() => { if (!disabled) setOpen(o => !o) }}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {triggerInner}
        </button>
      )}
      {panel}
    </div>
  )
}
