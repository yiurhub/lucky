// Shared search field: leading magnifier, controlled/uncontrolled value,
// optional loading glyph, optional trailing actions slot and a clear button.
// Token-styled from the same vocabulary as every other control so search boxes
// across panels share one height, radius, padding and focus treatment.

import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Icon } from './icon'
import { LoadingIndicator } from './loading-indicator'
import { useControllableState } from './use-controllable-state'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import css from './search-input.module.css'

export interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'defaultValue' | 'onChange' | 'size' | 'type'
> {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  placeholder?: string
  /** Density: `md` (32px, default) or `sm` (28px). */
  size?: 'sm' | 'md'
  /** Shows the shared loading glyph and marks the field busy. */
  loading?: boolean
  /** Accessible label of the clear button. */
  clearLabel?: string
  invalid?: boolean
  /** Called after the clear button empties the field. */
  onClear?: () => void
  /** Extra trailing controls pinned to the right edge, after the clear button. */
  actions?: ReactNode
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    defaultValue,
    onValueChange,
    placeholder,
    size = 'md',
    loading = false,
    clearLabel,
    invalid = false,
    onClear,
    actions,
    className,
    disabled,
    readOnly,
    onFocus,
    onBlur,
    'aria-label': ariaLabel,
    ...rest
  },
  ref,
) {
  const t = useT(NS)
  const [focused, setFocused] = useState(false)
  const [current, setValue] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: onValueChange,
  })
  const showClear = current !== '' && disabled !== true && readOnly !== true
  const hasActions = actions !== undefined
  const hasTrailing = loading || hasActions || showClear
  const rootClass = [
    css.field,
    size === 'sm' ? css.sm : '',
    hasTrailing ? css.hasTrailing : '',
    hasActions ? css.hasActions : '',
    loading ? css.hasLoading : '',
    focused ? css.focused : '',
    disabled === true ? css.disabled : '',
    className ?? '',
  ].filter(Boolean).join(' ')
  return (
    <div className={rootClass}>
      <span className={css.icon} aria-hidden="true">
        <Icon name="search" size={size === 'sm' ? 13 : 15} />
      </span>
      <input
        {...rest}
        ref={ref}
        type="search"
        role="searchbox"
        className={[
          'dsh-field',
          css.input,
          size === 'sm' ? 'dsh-field--sm' : '',
          invalid ? 'is-invalid' : '',
        ].filter(Boolean).join(' ')}
        value={current}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        aria-invalid={invalid || rest['aria-invalid'] || undefined}
        aria-busy={loading || undefined}
        disabled={disabled}
        readOnly={readOnly}
        autoComplete="off"
        spellCheck={false}
        onFocus={(e) => {
          setFocused(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          onBlur?.(e)
        }}
        onChange={(e) => { setValue(e.currentTarget.value) }}
      />
      <span className={css.actions}>
        {loading ? (
          <span className={css.loading} aria-hidden="true">
            <LoadingIndicator size={13} />
          </span>
        ) : null}
        {showClear ? (
          <button
            type="button"
            className={css.clear}
            aria-label={clearLabel ?? t('search.clear')}
            title={clearLabel ?? t('search.clear')}
            disabled={disabled}
            onMouseDown={(e) => { e.preventDefault() }}
            onClick={() => {
              setValue('')
              onClear?.()
            }}
          >
            <Icon name="close" size={14} />
          </button>
        ) : null}
        {actions}
      </span>
    </div>
  )
})
