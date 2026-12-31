// Sub-tab bar for nested switching inside a panel. Visually lighter
// than the top NavTabs — just a row of pill buttons. Supports controlled
// (`value`) and uncontrolled (`defaultValue`) selection plus WAI-ARIA
// arrow/Home/End navigation that skips disabled tabs.

import type { KeyboardEvent, ReactNode } from 'react'
import { useControllableState } from './use-controllable-state'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

export interface TabItem<T extends string> {
  value: T
  label: ReactNode
  disabled?: boolean
}

export interface TabsProps<T extends string> {
  items: readonly TabItem<T>[]
  /** Visual family: underline tabs (default) or the segmented capsule bar. */
  variant?: 'underline' | 'capsule'
  /** Capsule density: `md` (36px rail) or `sm` (32px rail). */
  size?: 'sm' | 'md'
  /** Extra class on the tablist root. */
  className?: string
  /** Extra class on every tab button (e.g. a minimum width). */
  itemClassName?: string
  /** Controlled selected value. Omit for uncontrolled usage with `defaultValue`. */
  value?: T
  defaultValue?: T
  onValueChange?: (value: T) => void
  /** Accessible name for the tablist. */
  label?: string
}

function walkIndex<T extends string>(
  items: readonly TabItem<T>[],
  from: number,
  key: string,
): number {
  if (items.length === 0) return -1
  if (key === 'Home') {
    return items.findIndex(item => !item.disabled)
  }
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

export function Tabs<T extends string>({
  items,
  variant = 'underline',
  size = 'md',
  className,
  itemClassName,
  value,
  defaultValue,
  onValueChange,
  label,
}: TabsProps<T>): React.JSX.Element {
  const t = useT(NS)
  const fallback = items[0]?.value ?? ('' as T)
  const [current, setCurrent] = useControllableState<T>({
    value: value === undefined ? undefined : value,
    defaultValue: defaultValue ?? fallback,
    onChange: onValueChange,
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
    <div
      className={[
        'ui-tabs',
        variant === 'capsule' ? `ui-tabs--capsule ui-tabs--${size}` : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
      role="tablist"
      aria-label={label ?? t('tabs.label')}
    >
      {items.map((it, index) => {
        const isActive = it.value === current
        return (
          <button
            key={it.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={it.disabled}
            className={`ui-tab${isActive ? ' active' : ''}${itemClassName ? ` ${itemClassName}` : ''}`}
            onClick={() => { setCurrent(it.value) }}
            onKeyDown={(e) => { onKeyDown(e, index) }}
            data-no-drag
          >
            {it.label}
          </button>
        )
      })}
    </div>
  )
}
