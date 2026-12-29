// Shared search field: leading magnifier, controlled/uncontrolled value,
// optional loading glyph, optional trailing actions slot and a clear button.
// Token-styled from the same vocabulary as every other control so search boxes
// across panels share one height, radius, padding and focus treatment.

import { forwardRef, useEffect, type InputHTMLAttributes, type ReactNode } from 'react'
import { useControllableState } from './use-controllable-state'
import css from './search-input.module.css'

/** dsh's own sprite glyphs (mounted lazily; same artwork as dsh SearchField). */
const SYSTEM_SEARCH_ICON = 'dsw-icon-search-outline-regular'
const SYSTEM_CLOSE_ICON = 'dsw-icon-close-fill-regular'

function SystemIcon({ id, size }: { id: string; size: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} data-icon={id} aria-hidden="true">
      <use href={`#${id}`} />
    </svg>
  )
}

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
  /** Extra trailing controls rendered before the clear button. */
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
    clearLabel = '清空搜索',
    invalid = false,
    onClear,
    actions,
    className,
    disabled,
    readOnly,
    'aria-label': ariaLabel,
    ...rest
  },
  ref,
) {
  const [current, setValue] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: onValueChange,
  })
  useEffect(() => {
    void import('./icon-sprite.js').then(({ installIconSprite }) => { installIconSprite() })
  }, [])
  const showClear = current !== '' && disabled !== true && readOnly !== true
  const hasTrailing = loading || actions !== undefined || showClear
  const rootClass = [
    css.field,
    size === 'sm' ? css.sm : '',
    hasTrailing ? css.hasTrailing : '',
    disabled === true ? css.disabled : '',
    className ?? '',
  ].filter(Boolean).join(' ')
  return (
    <div className={rootClass}>
      <span className={css.icon} aria-hidden="true">
        <SystemIcon id={SYSTEM_SEARCH_ICON} size={size === 'sm' ? 14 : 16} />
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
        onChange={(e) => { setValue(e.currentTarget.value) }}
      />
      <span className={css.actions}>
        {loading ? (
          <span className={css.loading} aria-hidden="true">
            <span className="ui-loading-glyph">✶</span>
          </span>
        ) : null}
        {actions}
        {showClear ? (
          <button
            type="button"
            className={css.clear}
            aria-label={clearLabel}
            title={clearLabel}
            disabled={disabled}
            onMouseDown={(e) => { e.preventDefault() }}
            onClick={() => {
              setValue('')
              onClear?.()
            }}
          >
            <SystemIcon id={SYSTEM_CLOSE_ICON} size={size === 'sm' ? 12 : 14} />
          </button>
        ) : null}
      </span>
    </div>
  )
})
