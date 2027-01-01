// Popover-style dropdown with controlled/uncontrolled value (single) or
// values (multi) and controlled/uncontrolled open state. The floating list
// panel is portalled to `document.body` so it's never clipped by an
// ancestor's overflow/transform or a low z-index. Position is computed on
// open and re-tracked while open; it closes once the trigger scrolls fully
// out of view.
//
// `searchable` puts the filter input inside the trigger (tags + input in
// multi mode, input-only in single mode). Keyboard navigation, outside
// click, IME composition and ARIA combobox/listbox wiring are built in.

import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icon'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import { useControllableState } from './use-controllable-state'

export interface DropdownItem<V extends string = string> {
  value: V
  label: string
  hint?: ReactNode
  sub?: string
  /** Leading icon (dsh icon set), rendered in both the trigger and the panel item. */
  icon?: ReactNode
}

export interface DropdownProps<V extends string = string> {
  items: readonly DropdownItem<V>[]
  /** Controlled single value. Omit for uncontrolled usage with `defaultValue`. */
  value?: V
  defaultValue?: V
  onValueChange?: (value: V) => void
  /** Controlled multi values (when `multi`). */
  values?: readonly string[]
  defaultValues?: readonly string[]
  onValuesChange?: (values: string[]) => void
  /** Multi-select: tags in trigger + checkboxes in panel. */
  multi?: boolean
  label?: string
  placeholder?: string
  /** Placeholder for the filter input while the panel is open. */
  searchPlaceholder?: string
  trailing?: ReactNode
  /** Trigger density: `md` pill (default) or `sm` compact pill. */
  size?: 'sm' | 'md'
  /** Form-field face (dsh field geometry: border-l2 hairline, r8, 32px)
   *  instead of the borderless filter pill. Form rows use this so the control
   *  matches the 32px `dsh-field` beside it. */
  variant?: 'pill' | 'field'
  block?: boolean
  disabled?: boolean
  /** Filter input inside the trigger. */
  searchable?: boolean
  /** Max visible tags before collapsing into "+N". Default 3. */
  maxTags?: number
  /** Allow Enter to add the typed text as a custom value even if it
   *  doesn't match any item (single-select closes; multi-select toggles). */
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
  /** Controlled open state. Omit for uncontrolled usage with `defaultOpen`. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** Focusable trigger id (label htmlFor target / Field wiring). */
  id?: string
  /** Name of the hidden input(s) carrying the value for native form submission. */
  name?: string
  invalid?: boolean
  required?: boolean
  'aria-describedby'?: string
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
  items,
  value,
  defaultValue,
  onValueChange,
  values,
  defaultValues,
  onValuesChange,
  multi = false,
  label,
  placeholder,
  searchPlaceholder,
  trailing,
  size = 'md',
  variant = 'pill',
  block,
  disabled,
  searchable = false,
  maxTags = 3,
  allowCustom = false,
  fitInputWidth = false,
  align = 'start',
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  id,
  name,
  invalid = false,
  required = false,
  'aria-describedby': ariaDescribedBy,
}: DropdownProps<V>): React.JSX.Element {
  const t = useT(NS)
  const [selected, setSelected] = useControllableState<V>({
    value,
    defaultValue: defaultValue ?? ('' as V),
    onChange: onValueChange,
  })
  const [selectedValues, setSelectedValues] = useControllableState<string[]>({
    value: values === undefined ? undefined : [...values],
    defaultValue: [...(defaultValues ?? [])],
    onChange: onValuesChange,
  })
  const [open, setOpen] = useControllableState<boolean>({
    value: openProp,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const [filter, setFilter] = useState('')
  const [highlight, setHighlight] = useState(0)
  const triggerRef = useRef<HTMLElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Programmatic refocus after choosing an option must not re-open the panel.
  const suppressFocusOpen = useRef(false)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const [pos, setPos] = useState<PanelPos | null>(null)
  const listId = useId()
  const labelId = `${listId}-label`
  const optionId = (i: number): string => `${listId}-opt-${i}`
  const setTrigger = useCallback((el: HTMLElement | null) => { triggerRef.current = el }, [])

  const active = multi ? undefined : items.find(it => it.value === selected)
  const selectedSet = multi ? new Set(selectedValues) : null

  const filtered =
    searchable && filter.trim()
      ? items.filter(
        it =>
          it.label.toLowerCase().includes(filter.toLowerCase()) ||
            it.value.toLowerCase().includes(filter.toLowerCase()),
      )
      : items
  const filteredCount = filtered.length
  const clampedHighlight =
    highlight < 0 || filteredCount === 0
      ? -1
      : Math.min(highlight, filteredCount - 1)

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
      minWidth: fitInputWidth ? r.width : Math.max(r.width, 120),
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

  // A new filter starts the keyboard walk from the first match. Layout
  // timing keeps this ahead of the open-seeding effect below.
  useLayoutEffect(() => {
    setHighlight(0)
  }, [filter])

  // Seed the keyboard highlight on the selected row on every closed → open
  // transition (button click, controlled open, focus or typing). The stale
  // highlight and the selected row otherwise both read as picked.
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!opening) return
    if (multi) {
      setHighlight(-1)
      return
    }
    const idx = items.findIndex(it => it.value === selected)
    setHighlight(idx >= 0 ? idx : 0)
  }, [open, multi, items, selected])

  // Clamp the highlight when the filtered list shrinks (or empties).
  useEffect(() => {
    setHighlight(h => (h < 0 ? -1 : Math.min(h, Math.max(filteredCount - 1, 0))))
  }, [filteredCount])

  // Reset the transient search text when the panel closes.
  useEffect(() => {
    if (open) return
    setFilter('')
    setHighlight(0)
  }, [open])

  // Focus the trigger input when the panel opens.
  useEffect(() => {
    if (!open || !searchable) return
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => { cancelAnimationFrame(id) }
  }, [open, searchable])

  // Keep the keyboard-highlighted option visible in a long list.
  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (!panel || clampedHighlight < 0) return
    const el = panel.querySelectorAll<HTMLElement>('[role="option"]').item(clampedHighlight) as HTMLElement | null
    if (el) el.scrollIntoView({ block: 'nearest' })
  }, [open, clampedHighlight, filteredCount])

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
      if (e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function openMenu(): void {
    if (disabled) return
    setOpen(true)
  }

  function toggleMenu(): void {
    if (disabled) return
    if (open) setOpen(false)
    else openMenu()
  }

  /** Resting highlight: the selected row for single-select, none for multi. */
  function baseHighlight(): number {
    if (multi) return -1
    const idx = filtered.findIndex(it => it.value === selected)
    return idx >= 0 ? idx : 0
  }

  function closePanel(refocus = false): void {
    setOpen(false)
    if (!refocus) return
    requestAnimationFrame(() => {
      if (searchable) {
        suppressFocusOpen.current = true
        inputRef.current?.focus()
        suppressFocusOpen.current = false
      } else triggerRef.current?.focus()
    })
  }

  function toggleValue(v: string): void {
    setSelectedValues(prev => prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v])
  }

  function handleKeyDown(e: React.KeyboardEvent): void {
    if (e.nativeEvent.isComposing) return
    if (!open) {
      if ((!searchable && e.key === ' ') || e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        openMenu()
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      if (filteredCount === 0) return
      setHighlight(Math.max(0, Math.min(clampedHighlight + 1, filteredCount - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (filteredCount === 0) return
      setHighlight(clampedHighlight < 0 ? filteredCount - 1 : Math.max(clampedHighlight - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      const pick = clampedHighlight >= 0 ? filtered.at(clampedHighlight) : undefined
      if (pick) {
        if (multi) {
          toggleValue(pick.value)
          setFilter('')
        } else {
          setSelected(pick.value)
          closePanel(true)
        }
      } else if (allowCustom && filter.trim()) {
        if (multi) {
          toggleValue(filter.trim())
          setFilter('')
        } else {
          setSelected(filter.trim() as V)
          closePanel(true)
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closePanel(true)
    } else if (e.key === 'Tab') {
      closePanel(false)
    }
  }

  const panel =
    open && pos
      ? createPortal(
        <div
          ref={panelRef}
          id={listId}
          className={`ui-dropdown-panel${pos.openUp ? ' is-open-up' : ''}`}
          role="listbox"
          aria-multiselectable={multi || undefined}
          aria-labelledby={label ? labelId : undefined}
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
            <div className="ui-dropdown-empty">{searchable && filter ? t('dropdown.noMatch', { filter }) : t('dropdown.empty')}</div>
          ) : (
            filtered.map((it, i) => {
              const isActive = multi ? (selectedSet?.has(it.value) ?? false) : it.value === selected
              const isHL = i === clampedHighlight
              return (
                <button
                  key={it.value}
                  id={optionId(i)}
                  type="button"
                  className={`ui-dropdown-item${isActive ? ' is-active' : ''}${isHL ? ' is-highlight' : ''}`}
                  onClick={() => {
                    if (multi) {
                      toggleValue(it.value)
                      setFilter('')
                    } else {
                      setSelected(it.value)
                      closePanel(true)
                    }
                  }}
                  onMouseEnter={() => { setHighlight(i) }}
                  onMouseLeave={() => { setHighlight(baseHighlight()) }}
                  role="option"
                  aria-selected={isActive}
                >
                  {multi ? (
                    <span className={`ui-dropdown-check${isActive ? ' is-checked' : ''}`}>
                      {isActive ? <Icon name="check" size={12} /> : null}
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
  const tagList = multi ? selectedValues : []
  const hasTags = tagList.length > 0
  const showPlaceholder = !hasTags && !filter && (
    open && searchable ? true : !(multi ? false : !!active)
  )
  const inputPlaceholder = showPlaceholder
    ? (open && searchable ? (searchPlaceholder ?? t('dropdown.searchPlaceholder')) : (placeholder ?? '—'))
    : ''
  const visibleTags = tagList.slice(0, maxTags)
  const overflowCount = tagList.length - visibleTags.length

  // Backspace on empty input removes the last tag.
  function handleInputKeyDown(e: React.KeyboardEvent): void {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Backspace' && filter === '' && tagList.length > 0) {
      e.preventDefault()
      toggleValue(tagList[tagList.length - 1])
      return
    }
    handleKeyDown(e)
  }

  const triggerInner = (
    <>
      <div className="ui-dropdown-tags">
        {visibleTags.map((v) => {
          const it = items.find(i => i.value === v)
          const tagLabel = it?.label ?? v
          return (
            <span key={v} className="ui-dropdown-tag">
              <span className="ui-dropdown-tag-label">{tagLabel}</span>
              <button
                type="button"
                className="ui-dropdown-tag-x"
                aria-label={t('dropdown.removeTag', { tag: tagLabel })}
                tabIndex={disabled ? -1 : 0}
                disabled={disabled}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    toggleValue(v)
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleValue(v)
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          )
        })}
        {overflowCount > 0 ? <span className="ui-dropdown-tag is-overflow">+{overflowCount}</span> : null}
      </div>
      {showInput ? (
        <input
          ref={inputRef}
          id={id}
          className="ui-dropdown-input"
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && clampedHighlight >= 0 && filtered[clampedHighlight] ? optionId(clampedHighlight) : undefined}
          aria-labelledby={label ? labelId : undefined}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          value={open ? filter : multi ? '' : (active?.label ?? selected)}
          onChange={(e) => {
            setFilter(e.currentTarget.value)
            if (!open) openMenu()
          }}
          onFocus={() => {
            if (!open && !suppressFocusOpen.current) openMenu()
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={inputPlaceholder}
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
          ) : !multi && selected ? (
            <span className="ui-dropdown-value-label">{selected}</span>
          ) : showPlaceholder ? (
            <span className="ui-dropdown-placeholder">{inputPlaceholder}</span>
          ) : null}
        </span>
      )}
      <span className="ui-dropdown-trailing">
        {trailing}
        <Icon name="chevron-down" size={10} className="ui-dropdown-chevron" />
      </span>
    </>
  )

  const triggerClass = `ui-dropdown-trigger${multi ? ' is-multi' : ''}${disabled ? ' is-disabled' : ''}${invalid ? ' is-invalid' : ''}`

  return (
    <div
      className={[
        'ui-dropdown',
        size === 'sm' ? 'is-compact' : '',
        variant === 'field' ? 'is-field' : '',
        block ? 'is-block' : '',
        open ? 'is-open' : '',
        searchable ? 'is-searchable' : '',
      ].filter(Boolean).join(' ')}
    >
      {label ? <span id={labelId} className="ui-dropdown-label">{label}</span> : null}
      {name ? (
        multi
          ? selectedValues.map(v => <input key={v} type="hidden" name={name} value={v} />)
          : <input type="hidden" name={name} value={selected} />
      ) : null}
      {searchable ? (
        <div
          ref={setTrigger}
          className={triggerClass}
          onClick={() => {
            if (!disabled && !open) openMenu()
          }}
        >
          {triggerInner}
        </div>
      ) : multi ? (
        <div
          ref={setTrigger}
          id={id}
          className={triggerClass}
          role="combobox"
          tabIndex={disabled ? -1 : 0}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          aria-disabled={disabled || undefined}
          aria-labelledby={label ? labelId : undefined}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          onClick={() => { toggleMenu() }}
          onKeyDown={handleKeyDown}
        >
          {triggerInner}
        </div>
      ) : (
        <button
          ref={setTrigger}
          id={id}
          type="button"
          className={triggerClass}
          onClick={toggleMenu}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          aria-labelledby={label ? labelId : undefined}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          onKeyDown={handleKeyDown}
        >
          {triggerInner}
        </button>
      )}
      {panel}
    </div>
  )
}
