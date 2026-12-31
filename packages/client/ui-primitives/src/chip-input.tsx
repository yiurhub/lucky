// Multi-value text input: each committed value becomes a removable chip; the
// trailing inline input commits on Enter/comma/blur or whole-line paste. The
// draft text is held locally and is NOT part of `values` until committed.
// Values support controlled (`values`) / uncontrolled (`defaultValues`) usage.

import { forwardRef, useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { Icon } from './icon'
import { useControllableState } from './use-controllable-state'
import { NS } from './locales.js'

export interface ChipInputProps {
  /** Controlled values. Omit for uncontrolled usage with `defaultValues`. */
  values?: readonly string[]
  defaultValues?: readonly string[]
  onValueChange?: (next: string[]) => void
  placeholder?: string
  /** Display hint for the trailing input when chips are present. */
  hint?: string
  /** Render chips without input or remove buttons. */
  readOnly?: boolean
  disabled?: boolean
  /** Density: `md` (32px well) or `sm` (28px). */
  size?: 'sm' | 'md'
  invalid?: boolean
  required?: boolean
  id?: string
  /** When set, renders one hidden input per value under this name. */
  name?: string
  'aria-label'?: string
  'aria-describedby'?: string
}

export const ChipInput = forwardRef<HTMLInputElement, ChipInputProps>(function ChipInput({
  values: valuesProp,
  defaultValues,
  onValueChange,
  placeholder,
  hint,
  readOnly = false,
  disabled = false,
  size = 'md',
  invalid = false,
  required = false,
  id,
  name,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
}, ref) {
  const t = useT(NS)
  const [values, setValues] = useControllableState<string[]>({
    value: valuesProp === undefined ? undefined : [...valuesProp],
    defaultValue: [...(defaultValues ?? [])],
    onChange: onValueChange,
  })
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const valuesRef = useRef(values)
  const draftRef = useRef(draft)
  const disabledRef = useRef(disabled)
  const readOnlyRef = useRef(readOnly)
  valuesRef.current = values
  draftRef.current = draft
  disabledRef.current = disabled
  readOnlyRef.current = readOnly

  const setInputRef = useCallback((el: HTMLInputElement | null): void => {
    inputRef.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref !== null) (ref as RefObject<HTMLInputElement | null> & { current: HTMLInputElement | null }).current = el
  }, [ref])

  function commitMany(raws: readonly string[], resetDraft = true): void {
    const additions = raws.map(raw => raw.trim()).filter(Boolean)
    if (additions.length === 0) return
    const next = [...valuesRef.current, ...additions]
    valuesRef.current = next
    setValues(next)
    draftRef.current = ''
    if (resetDraft) setDraft('')
  }

  function commit(raw: string): void {
    commitMany([raw])
  }

  function removeAt(i: number): void {
    const next = valuesRef.current.filter((_, idx) => idx !== i)
    valuesRef.current = next
    setValues(next)
  }

  function updateDraft(value: string): void {
    draftRef.current = value
    setDraft(value)
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>): void {
    if (disabled) return
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      commit(draft)
    } else if (e.key === 'Backspace' && draft === '' && valuesRef.current.length > 0) {
      e.preventDefault()
      removeAt(valuesRef.current.length - 1)
    }
  }

  // On unmount, commit any pending draft through refs so a quick form submit
  // doesn't lose the in-progress value and doesn't read first-render state.
  useEffect(
    () => () => {
      if (!disabledRef.current && !readOnlyRef.current && draftRef.current.trim()) {
        commitMany([draftRef.current], false)
      }
    },
    [],
  )

  const rootClass = [
    'ui-chip-input',
    size === 'sm' ? 'is-sm' : '',
    invalid ? 'is-invalid' : '',
    disabled ? 'is-disabled' : '',
  ].filter(Boolean).join(' ')

  if (readOnly) {
    return (
      <div className="ui-chip-input">
        {values.map((v, i) => (
          <span key={`${i}-${v}`} className="ui-chip">
            <span className="ui-chip-label">{v}</span>
          </span>
        ))}
      </div>
    )
  }

  return (
    <div className={rootClass} onClick={() => { if (!disabled) inputRef.current?.focus() }}>
      {name
        ? values.map((v, i) => <input key={`${i}-${v}`} type="hidden" name={name} value={v} />)
        : null}
      {values.map((v, i) => (
        <span key={`${i}-${v}`} className="ui-chip">
          <span className="ui-chip-label">{v}</span>
          <button
            type="button"
            className="ui-chip-x"
            disabled={disabled}
            aria-label={t('chip.remove', { value: v })}
            onClick={(e) => {
              e.stopPropagation()
              removeAt(i)
            }}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
      <input
        ref={setInputRef}
        id={id}
        type="text"
        className="ui-chip-input-field"
        value={draft}
        placeholder={values.length === 0 ? placeholder : hint}
        disabled={disabled}
        required={required && values.length === 0 ? true : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid || undefined}
        onChange={(e) => { updateDraft(e.currentTarget.value) }}
        onKeyDown={onKey}
        onBlur={() => { if (!disabled) commit(draftRef.current) }}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text')
          if (text && /[\s,]/.test(text)) {
            e.preventDefault()
            commitMany(text.split(/[\s,]+/))
          }
        }}
      />
    </div>
  )
})
