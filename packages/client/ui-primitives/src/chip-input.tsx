// Multi-value text input: each committed value becomes a removable
// chip; the trailing inline input commits on Enter/comma/blur or
// whole-line paste. The draft text is held locally and is NOT part
// of `values` until committed.

import { useState, useRef, useEffect, type KeyboardEvent } from 'react'

interface Props {
  values: string[]
  onChange: (next: string[]) => void
  placeholder?: string
  /** Display hint for the trailing input. */
  hint?: string
  /** Render chips without input or remove buttons. */
  readOnly?: boolean
}

export function ChipInput({ values, onChange, placeholder, hint, readOnly = false }: Props): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const valuesRef = useRef(values)
  const onChangeRef = useRef(onChange)
  const draftRef = useRef(draft)
  valuesRef.current = values
  onChangeRef.current = onChange

  function commitMany(raws: readonly string[]): void {
    const additions = raws.map(raw => raw.trim()).filter(Boolean)
    if (additions.length === 0) return
    const next = [...valuesRef.current, ...additions]
    valuesRef.current = next
    onChangeRef.current(next)
    draftRef.current = ''
    setDraft('')
  }

  function commit(raw: string): void {
    commitMany([raw])
  }

  function removeAt(i: number): void {
    const next = valuesRef.current.filter((_, idx) => idx !== i)
    valuesRef.current = next
    onChangeRef.current(next)
  }

  function updateDraft(value: string): void {
    draftRef.current = value
    setDraft(value)
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>): void {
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
      if (draftRef.current.trim()) commitMany([draftRef.current])
    },
    [],
  )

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
    <div className="ui-chip-input" onClick={() => inputRef.current?.focus()}>
      {values.map((v, i) => (
        <span key={`${i}-${v}`} className="ui-chip">
          <span className="ui-chip-label">{v}</span>
          <button
            type="button"
            className="ui-chip-x"
            aria-label={`移除 ${v}`}
            onClick={(e) => {
              e.stopPropagation()
              removeAt(i)
            }}
          >
            ×
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        type="text"
        className="ui-chip-input-field"
        value={draft}
        placeholder={values.length === 0 ? placeholder : hint}
        onChange={(e) => { updateDraft(e.currentTarget.value) }}
        onKeyDown={onKey}
        onBlur={() => { commit(draftRef.current) }}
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
}
