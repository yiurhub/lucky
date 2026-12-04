// Form controls (text, textarea, toggle, slider, button, link).
// Every control exposes a string/boolean/number `onChange` (not a
// synthetic event). The native `<select>` has been replaced by the
// shared `Dropdown` popover (see dropdown.tsx).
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

import { Suspense, lazy, useState } from 'react'
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react'
import { Icon } from './icon'

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  onChange?: (v: string) => void
  /** Show a trailing clear button when the field has a value. */
  clearable?: boolean
}

/** Text input with the shared focus ring. `onChange` receives the
 *  current value as a string. A `type="password"` field carries a
 *  trailing eye toggle that flips it to plain text; no caller prop. */
export function TextInput({ onChange, className, type, clearable = false, value, ...rest }: InputProps): React.JSX.Element {
  const [revealed, setRevealed] = useState(false)
  const needsWrap = type === 'password' || clearable
  const hasValue = value !== undefined && String(value) !== ''
  const field = (
    <input
      {...rest}
      value={value}
      type={type === 'password' && revealed ? 'text' : type}
      className={`dsh-field${needsWrap ? ' dsh-field--reveal' : ''}${className ? ` ${className}` : ''}`}
      onChange={onChange ? (e) => { onChange(e.currentTarget.value) } : undefined}
    />
  )
  if (!needsWrap) return field
  return (
    <span className="dsh-field-wrap">
      {field}
      {clearable && hasValue ? (
        <button
          type="button"
          className="dsh-field-eye"
          aria-label="清空"
          title="清空"
          onMouseDown={(e) => { e.preventDefault() }}
          onClick={() => { onChange?.('') }}
        >
          <Icon name="close" size={14} />
        </button>
      ) : null}
      {type === 'password' ? (
        <button
          type="button"
          className="dsh-field-eye"
          aria-label={revealed ? '隐藏密码' : '显示密码'}
          aria-pressed={revealed}
          onMouseDown={(e) => { e.preventDefault() }}
          onClick={() => { setRevealed(v => !v) }}
        >
          <Icon name={revealed ? 'eye-off' : 'eye'} size={16} />
        </button>
      ) : null}
    </span>
  )
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange'> & {
  onChange?: (v: string) => void
}

/** Multi-line text input with the shared focus ring. */
export function TextArea({ onChange, className, ...rest }: TextAreaProps): React.JSX.Element {
  return (
    <textarea
      {...rest}
      className={`dsh-field dsh-field--area${className ? ` ${className}` : ''}`}
      onChange={onChange ? (e) => { onChange(e.currentTarget.value) } : undefined}
    />
  )
}

interface ToggleProps {
  checked: boolean
  onChange: (v: boolean) => void
  label: ReactNode
  disabled?: boolean
}

/**
 * Pill-shaped checkbox. The hidden native input keeps keyboard /
 * screen-reader semantics; the visible surface is a pill that slides
 * a knob. Business primary when on, border-l2 track when off.
 */
export function Toggle({ checked, onChange, label, disabled }: ToggleProps): React.JSX.Element {
  return (
    <label className={`ui-toggle${checked ? ' on' : ''}${disabled ? ' disabled' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => { onChange(e.currentTarget.checked) }}
      />
      <span className="ui-toggle-track" aria-hidden="true">
        <span className="ui-toggle-knob" />
      </span>
      <span className="ui-toggle-label">{label}</span>
    </label>
  )
}

interface SliderProps {
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  /** Format function for the right-hand value display. */
  format?: (v: number) => string
}

/**
 * Range input with a tabular-numeral value display on the right.
 * `onChange` receives the parsed number; `format` lets callers show
 * the value with units / rounding.
 */
export function Slider({ value, min, max, step, onChange, format }: SliderProps): React.JSX.Element {
  return (
    <div className="ui-slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => { onChange(Number(e.currentTarget.value)) }}
      />
      <span className="ui-slider-val">{format ? format(value) : value}</span>
    </div>
  )
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'variant'> & {
  variant?: ButtonVariant
  /** dsh capsule height — 'sm' 28px (settings default) / 'md' 36px
   *  (strong-CTA surfaces). Defaults to sm; callers rarely pass this. */
  size?: 'md' | 'sm'
  /** Square icon-only button — pads evenly so the icon reads centered
   *  and the hit area is big enough for a row-trailing button. */
  iconOnly?: boolean
  children: ReactNode
}

/** The delegated dsh Button, loaded on demand. Lives in its own module
 *  so the barrel's static graph stays dsh-free (see file header). */
const DshButtonLazy = lazy(() => import('./button-dsh').then(m => ({ default: m.DshButton })))

function DshButtonFallback({
  variant,
  iconOnly,
  compact,
  className,
  children,
  ...rest
}: Omit<ButtonProps, 'variant'> & { variant: 'primary' | 'ghost' | 'outline'; compact?: boolean }): React.JSX.Element {
  return (
    <button
      type="button"
      {...rest}
      className={`ui-btn ${variant}${iconOnly ? ' icon-only' : ''}${compact ? '' : ' lg'}${className ? ` ${className}` : ''}`}
    >
      {children}
    </button>
  )
}

/** Map the legacy variant names onto the dsh Button visual families:
 *  secondary → outline (border-l2 hairline), ghost stays ghost. Danger
 *  has no dsh family — it keeps a local error-token class. The
 *  `ui-btn` class rides along on both paths as a state-hook for the
 *  phase-morph rules (cron/persona save phases recolor the confirm
 *  button); geometry lives in the dsh module CSS + the fallback rules
 *  in style-console.css.
 *
 *  Size follows the upstream settings-page rhythm (ui-settings-general):
 *  every form-row / header button renders the compact sm capsule
 *  (28px, 12/18 type); strong-CTA surfaces pass size="md". */
export function Button({
  variant = 'secondary',
  size,
  iconOnly,
  className,
  children,
  ...rest
}: ButtonProps): React.JSX.Element {
  const sm = (size ?? 'sm') === 'sm'
  if (variant === 'danger') {
    return (
      <button
        type="button"
        {...rest}
        className={`ui-btn danger${sm ? '' : ' lg'}${iconOnly ? ' icon-only' : ''}${className ? ` ${className}` : ''}`}
      >
        {children}
      </button>
    )
  }
  const dshVariant = variant === 'primary' ? 'primary' : variant === 'ghost' ? 'ghost' : 'outline'
  return (
    <Suspense
      fallback={
        <DshButtonFallback variant={dshVariant} iconOnly={iconOnly} compact={sm} className={className} {...rest}>
          {children}
        </DshButtonFallback>
      }
    >
      <LazyDshButton variant={dshVariant} size={size ?? 'sm'} iconOnly={iconOnly} className={className} {...rest}>
        {children}
      </LazyDshButton>
    </Suspense>
  )
}

interface LazyDshButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'variant'> {
  variant: 'primary' | 'ghost' | 'outline'
  size?: 'md' | 'sm'
  iconOnly?: boolean
  className?: string
  children?: ReactNode
}

/** Renders nothing until the dsh module resolves, then swaps to the real
 *  capsule — the Suspense fallback above paints the same shape meanwhile.
 *  (A second component layer so the lazy boundary never remounts when the
 *  caller re-renders.) */
function LazyDshButton({
  variant,
  size,
  iconOnly,
  className,
  children,
  ...rest
}: LazyDshButtonProps): React.JSX.Element {
  return (
    <DshButtonLazy
      {...rest}
      variant={variant}
      size={size}
      className={`ui-btn ${variant}${iconOnly ? ' icon-only' : ''}${className ? ` ${className}` : ''}`}
    >
      {children}
    </DshButtonLazy>
  )
}

interface LinkProps {
  onClick: () => void
  children: ReactNode
}

/** Inline link — for "reset to default" and similar affordances. */
export function Link({ onClick, children }: LinkProps): React.JSX.Element {
  return (
    <button type="button" className="ui-link" onClick={onClick}>
      {children}
    </button>
  )
}
