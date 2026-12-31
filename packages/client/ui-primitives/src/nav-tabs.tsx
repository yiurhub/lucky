// Two visual variants: 'switch' (capsule of icon buttons, used as the
// settings window's top nav) and 'cards' (wider card-segmented layout
// for in-panel sub-tabs). Supports controlled (`value`) and uncontrolled
// (`defaultValue`) selection; `value={null}` renders every item idle.

import type { KeyboardEvent, ReactNode } from 'react'
import { Icon, type IconName } from './icon'
import { useControllableState } from './use-controllable-state'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

export interface NavItem<T extends string> {
  value: T
  /** Accessible label / tooltip / visible label. */
  label: string
  icon?: IconName
  /** Trailing badge (count). */
  trailing?: ReactNode
  disabled?: boolean
}

export interface NavTabsProps<T extends string> {
  items: readonly NavItem<T>[]
  /** Controlled active value; `null` renders every item idle. Omit for uncontrolled usage. */
  value?: T | null
  defaultValue?: T | null
  onValueChange?: (value: T) => void
  /** 'switch' (default) = capsule of icon buttons. 'cards' = wider
   *  card-segmented layout. */
  variant?: 'switch' | 'cards'
  /** Optional right-aligned slot in the row. */
  trailing?: ReactNode
  /** Accessible name for the tablist. */
  label?: string
}

function walkIndex<T extends string>(
  items: readonly NavItem<T>[],
  from: number,
  key: string,
): number {
  if (items.length === 0) return -1
  if (key === 'Home') return items.findIndex(item => !item.disabled)
  if (key === 'End') {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (!items[i].disabled) return i
    }
    return -1
  }
  const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0
  if (step === 0) return -1
  for (let offset = 1; offset <= items.length; offset += 1) {
    const candidate = ((from + step * offset) % items.length + items.length) % items.length
    if (!items[candidate].disabled) return candidate
  }
  return -1
}

export function NavTabs<T extends string>({
  items,
  value,
  defaultValue,
  onValueChange,
  variant = 'switch',
  trailing,
  label,
}: NavTabsProps<T>): React.JSX.Element {
  const t = useT(NS)
  const fallback = defaultValue !== undefined ? defaultValue : (items[0]?.value ?? null)
  const [current, setCurrent] = useControllableState<T | null>({
    value: value === undefined ? undefined : value,
    defaultValue: fallback,
    onChange: (next) => { if (next !== null) onValueChange?.(next) },
  })

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const next = walkIndex(items, index, e.key)
    if (next < 0) return
    e.preventDefault()
    setCurrent(items[next].value)
    const tab = e.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]
    tab?.focus()
  }

  return (
    <nav
      className={`ui-nav-tabs is-${variant}${current === null ? ' has-no-active' : ''}`}
      role="tablist"
      aria-label={label ?? t('nav.label')}
    >
      <ul className="ui-nav-tabs-list">
        {items.map((it, index) => {
          const isActive = current !== null && it.value === current
          return (
            <li key={it.value}>
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={it.label}
                title={it.label}
                disabled={it.disabled}
                className={`ui-nav-tab${isActive ? ' active' : ''}`}
                onClick={() => { setCurrent(it.value) }}
                onKeyDown={(e) => { onKeyDown(e, index) }}
                data-no-drag
              >
                {it.icon ? (
                  <span className="ui-nav-tab-icon" aria-hidden="true">
                    <Icon name={it.icon} size={14} />
                  </span>
                ) : null}
                <span className="ui-nav-tab-label">{it.label}</span>
                {it.trailing ? <span className="ui-nav-tab-trailing">{it.trailing}</span> : null}
              </button>
            </li>
          )
        })}
      </ul>
      {trailing ? <div className="ui-nav-tabs-trailing">{trailing}</div> : null}
    </nav>
  )
}
