// Form controls (text, textarea, toggle, slider, button, link).
// Every control supports controlled (`value`/`checked`) and uncontrolled
// (`defaultValue`/`defaultChecked`) usage through the shared
// useControllableState cell. Value controls report through `onValueChange`,
// Toggle through `onCheckedChange` — never a synthetic DOM event.
//
// Visual engine is the published dsh primitives: Button delegates to
// @deepseek-ai/dsh-client-ui-primitives (its module CSS carries the
// capsule geometry + --lucky-alias-button-* tokens); TextInput/TextArea
// render the dsh field vocabulary (32px field, border-l2, r8) via the
// shared `dsh-field` class. Only the controls the package doesn't ship
// (Toggle / Slider / Link) keep local classes — restyled in
// style-console.css purely through --lucky-* tokens.
//
// The dsh package is one ESM index — importing it statically from this
// barrel drags the whole markdown/KaTeX/shiki tree into every window,
// including the lightweight ask/approval entries that only want a
// button. Button therefore renders through a lazy dsh module with a
// plain-button fallback for the first frames.

import { Suspense, forwardRef, lazy } from 'react'
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from 'react'
import { Icon } from './icon'
import { useControllableState } from './use-controllable-state'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const LOADING_GLYPH = '✶'

export interface TextInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'defaultValue' | 'onChange' | 'size'
> {
  value?: string | number
  defaultValue?: string | number
  onValueChange?: (v: string) => void
  /** Show a trailing clear button when the field has a value. */
  clearable?: boolean
  /** Field density; `md` is the 32px dsh field (default), `sm` the 28px variant. */
  size?: 'sm' | 'md'
  /** Marks the field invalid (aria-invalid + error border) without replacing native aria-invalid. */
  invalid?: boolean
}

/** Text input with the shared focus ring. A `type="password"` field carries a
 *  trailing eye toggle that flips it to plain text; no caller prop. */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  {
    value,
    defaultValue,
    onValueChange,
    className,
    type,
    clearable = false,
    size = 'md',
    invalid = false,
    disabled,
    readOnly,
    ...rest
  },
  ref,
) {
  const t = useT(NS)
  const [current, setValue] = useControllableState<string>({
    value: value === undefined ? undefined : String(value),
    defaultValue: defaultValue === undefined ? '' : String(defaultValue),
    onChange: onValueChange,
  })
  const [revealed, setRevealed] = useControllableState<boolean>({ defaultValue: false })
  const showPasswordReveal = type === 'password' && revealed
  const hasValue = current !== ''
  const canClear = clearable && hasValue && !disabled && !readOnly
  const canReveal = type === 'password' && !disabled && !readOnly
  const needsWrap = type === 'password' || clearable
  const doubleAction = type === 'password' && clearable
  const ariaInvalid = invalid || rest['aria-invalid'] || undefined
  const field = (
    <input
      {...rest}
      ref={ref}
      value={current}
      disabled={disabled}
      readOnly={readOnly}
      aria-invalid={ariaInvalid}
      type={type === 'password' && showPasswordReveal ? 'text' : type}
      className={[
        'dsh-field',
        size === 'sm' ? 'dsh-field--sm' : '',
        invalid ? 'is-invalid' : '',
        needsWrap ? 'dsh-field--reveal' : '',
        doubleAction ? 'dsh-field--double-action' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
      onChange={(e) => { setValue(e.currentTarget.value) }}
    />
  )
  if (!needsWrap) return field
  return (
    <span className="dsh-field-wrap">
      {field}
      {canClear || canReveal ? (
        <span className="dsh-field-actions">
          {canClear ? (
            <button
              type="button"
              className="dsh-field-eye"
              aria-label={t('input.clear')}
              title={t('input.clear')}
              onMouseDown={(e) => { e.preventDefault() }}
              onClick={() => { setValue('') }}
            >
              <Icon name="close" size={14} />
            </button>
          ) : null}
          {canReveal ? (
            <button
              type="button"
              className="dsh-field-eye"
              aria-label={revealed ? t('input.hidePassword') : t('input.showPassword')}
              aria-pressed={revealed}
              onMouseDown={(e) => { e.preventDefault() }}
              onClick={() => { setRevealed(v => !v) }}
            >
              <Icon name={revealed ? 'eye-off' : 'eye'} size={16} />
            </button>
          ) : null}
        </span>
      ) : null}
    </span>
  )
})

export interface TextAreaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'defaultValue' | 'onChange'
> {
  value?: string
  defaultValue?: string
  onValueChange?: (v: string) => void
  size?: 'sm' | 'md'
  invalid?: boolean
}

/** Multi-line text input with the shared focus ring. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { value, defaultValue, onValueChange, className, size = 'md', invalid = false, ...rest },
  ref,
) {
  const [current, setValue] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: onValueChange,
  })
  return (
    <textarea
      {...rest}
      ref={ref}
      value={current}
      aria-invalid={invalid || rest['aria-invalid'] || undefined}
      className={[
        'dsh-field',
        'dsh-field--area',
        size === 'sm' ? 'dsh-field--sm' : '',
        invalid ? 'is-invalid' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
      onChange={(e) => { setValue(e.currentTarget.value) }}
    />
  )
})

export interface ToggleProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'checked' | 'defaultChecked' | 'onChange' | 'children' | 'size'
> {
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?: (checked: boolean) => void
  label?: ReactNode
  size?: 'sm' | 'md'
}

/**
 * Pill-shaped switch. The hidden native input keeps keyboard /
 * screen-reader semantics; the visible surface is a pill that slides
 * a knob. Business primary when on, border-l2 track when off.
 */
export const Toggle = forwardRef<HTMLInputElement, ToggleProps>(function Toggle(
  {
    checked,
    defaultChecked,
    onCheckedChange,
    label,
    disabled,
    size = 'md',
    className,
    ...rest
  },
  ref,
) {
  const [current, setChecked] = useControllableState<boolean>({
    value: checked,
    defaultValue: defaultChecked ?? false,
    onChange: onCheckedChange,
  })
  return (
    <label
      className={[
        'ui-toggle',
        current ? 'on' : '',
        disabled ? 'disabled' : '',
        size === 'sm' ? 'is-sm' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
    >
      <input
        {...rest}
        ref={ref}
        type="checkbox"
        role="switch"
        checked={current}
        aria-checked={current}
        disabled={disabled}
        onChange={(e) => { setChecked(e.currentTarget.checked) }}
      />
      <span className="ui-toggle-track" aria-hidden="true">
        <span className="ui-toggle-knob" />
      </span>
      {label != null ? <span className="ui-toggle-label">{label}</span> : null}
    </label>
  )
})

export interface SliderProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'defaultValue' | 'min' | 'max' | 'step' | 'onChange'
> {
  value?: number
  defaultValue?: number
  min?: number
  max?: number
  step?: number
  onValueChange?: (v: number) => void
  /** Format function for the right-hand value display (and aria-valuetext). */
  format?: (v: number) => string
}

/**
 * Range input with a tabular-numeral value display on the right.
 * `onValueChange` receives the parsed number; `format` lets callers show
 * the value with units / rounding.
 */
export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  {
    value,
    defaultValue,
    min = 0,
    max = 100,
    step = 1,
    onValueChange,
    format,
    ...rest
  },
  ref,
) {
  const [current, setValue] = useControllableState<number>({
    value,
    defaultValue: defaultValue ?? min,
    onChange: onValueChange,
  })
  const formatted = format ? format(current) : undefined
  return (
    <div className="ui-slider">
      <input
        {...rest}
        ref={ref}
        type="range"
        min={min}
        max={max}
        step={step}
        value={current}
        aria-valuetext={rest['aria-valuetext'] ?? formatted}
        onChange={(e) => { setValue(Number(e.currentTarget.value)) }}
      />
      <span className="ui-slider-val" aria-hidden="true">{formatted ?? current}</span>
    </div>
  )
})

export type ButtonVariant = 'primary' | 'outline' | 'ghost' | 'danger'

/** Button heights, matched to the form-control scale: `sm` 28px (row/toolbar
 *  action), `field` 32px (in-form action beside a dsh field), `md` 36px (modal
 *  footer / strong CTA). */
export type ButtonSize = 'sm' | 'md' | 'field'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ButtonVariant
  /** Control height — `sm` 28px (settings default), `field` 32px (in-form),
   *  `md` 36px (strong-CTA surfaces). */
  size?: ButtonSize
  /** Square icon-only button — pads evenly so the icon reads centered
   *  and the hit area is big enough for a row-trailing button. */
  iconOnly?: boolean
  /** Busy state: disables the button, sets aria-busy and shows the shared loading glyph. */
  loading?: boolean
  children: ReactNode
}

function buttonClassName(
  variant: ButtonVariant,
  size: ButtonSize,
  iconOnly: boolean | undefined,
  className: string | undefined,
): string {
  const sizeClass = size === 'md' ? ' lg' : size === 'field' ? ' is-field' : ''
  return `ui-btn ${variant}${sizeClass}${iconOnly ? ' icon-only' : ''}${className ? ` ${className}` : ''}`
}

/** The delegated dsh Button, loaded on demand. Lives in its own module
 *  so the barrel's static graph stays dsh-free (see file header). */
const DshButtonLazy = lazy(() => import('./button-dsh').then(m => ({ default: m.DshButton })))

type FallbackButtonProps = Omit<ButtonProps, 'variant'> & {
  variant: 'primary' | 'ghost' | 'outline' | 'danger'
}

const DshButtonFallback = forwardRef<HTMLButtonElement, FallbackButtonProps>(function DshButtonFallback(
  { variant, size = 'sm', iconOnly, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={buttonClassName(variant, size, iconOnly, className)}
    >
      {children}
    </button>
  )
})

/** Map the kit's variant names onto the dsh Button visual families:
 *  outline/ghost/primary delegate, danger keeps a local error-token class.
 *  The `ui-btn` class rides along on both paths as a state-hook for the
 *  phase-morph rules; geometry lives in the dsh module CSS + fallback rules
 *  in style-console.css. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'outline', size = 'sm', iconOnly, loading = false, disabled, className, children, ...rest },
  ref,
) {
  const isDisabled = disabled === true || loading
  const content = (
    <>
      {loading ? <span className="ui-loading-glyph" aria-hidden="true">{LOADING_GLYPH}</span> : null}
      {children}
    </>
  )
  if (variant === 'danger') {
    return (
      <button
        ref={ref}
        type="button"
        {...rest}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        className={buttonClassName('danger', size, iconOnly, className)}
      >
        {content}
      </button>
    )
  }
  return (
    <Suspense
      fallback={
        <DshButtonFallback
          ref={ref}
          variant={variant}
          size={size}
          iconOnly={iconOnly}
          disabled={isDisabled}
          aria-busy={loading || undefined}
          className={className}
          {...rest}
        >
          {content}
        </DshButtonFallback>
      }
    >
      <LazyDshButton
        ref={ref}
        variant={variant}
        size={size}
        iconOnly={iconOnly}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        className={className}
        {...rest}
      >
        {content}
      </LazyDshButton>
    </Suspense>
  )
})

interface LazyDshButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'variant'> {
  variant: 'primary' | 'ghost' | 'outline'
  size?: ButtonSize
  iconOnly?: boolean
  className?: string
  children?: ReactNode
}

/** Second layer so the lazy boundary never remounts when the caller re-renders. */
const LazyDshButton = forwardRef<HTMLButtonElement, LazyDshButtonProps>(function LazyDshButton(
  { variant, size = 'sm', iconOnly, className, children, ...rest },
  ref,
) {
  return (
    <DshButtonLazy
      ref={ref}
      {...rest}
      variant={variant}
      size={size === 'md' ? 'md' : 'sm'}
      className={buttonClassName(variant, size, iconOnly, className)}
    >
      {children}
    </DshButtonLazy>
  )
})

export interface LinkProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  children: ReactNode
}

/** Inline link — for "reset to default" and similar affordances. */
export const Link = forwardRef<HTMLButtonElement, LinkProps>(function Link(
  { className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={`ui-link${className ? ` ${className}` : ''}`}
    >
      {children}
    </button>
  )
})
