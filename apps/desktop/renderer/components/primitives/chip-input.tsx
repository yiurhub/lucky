// Multi-value text input: each committed value becomes a removable
// chip; the trailing inline input commits on Enter/comma/blur or
// whole-line paste. The draft text is held locally and is NOT part
// of `values` until committed.

import { useState, useRef, useEffect, type KeyboardEvent } from 'react';

interface Props {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Display hint for the trailing input. */
  hint?: string;
  /** Render chips without input or remove buttons. */
  readOnly?: boolean;
}

export function ChipInput({ values, onChange, placeholder, hint, readOnly = false }: Props): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  function commit(raw: string): void {
    const v = raw.trim();
    if (!v) return;
    onChange([...values, v]);
    setDraft('');
  }

  function removeAt(i: number): void {
    onChange(values.filter((_, idx) => idx !== i));
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
      e.preventDefault();
      removeAt(values.length - 1);
    }
  }

  // On unmount, commit any pending draft so a quick form submit
  // doesn't lose the in-progress value. Parent's onChange runs once.
  useEffect(
    () => () => {
      if (draft) commit(draft);
    },
    []
  );

  if (readOnly) {
    return (
      <div className="ui-chip-input">
        {values.map((v, i) => (
          <span key={`${i}-${v}`} className="ui-chip">
            <span className="ui-chip-label">{v}</span>
          </span>
        ))}
      </div>
    );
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
              e.stopPropagation();
              removeAt(i);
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
        onChange={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={onKey}
        onBlur={() => commit(draft)}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (text && /[\s,]/.test(text)) {
            e.preventDefault();
            for (const part of text.split(/[\s,]+/)) commit(part);
          }
        }}
      />
    </div>
  );
}
