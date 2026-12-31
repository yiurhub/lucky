// Unified loading / empty / error placeholder. Uses claude-code's ✶
// glyph + breathing-opacity animation for the loading variant — no
// CSS spinner / three-dot / rotating ring anywhere in the renderer.

import type { ReactNode } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'

type Variant = 'loading' | 'empty' | 'error'

export interface EmptyStateProps {
  variant: Variant
  title: ReactNode
  hint?: ReactNode
  action?: { label: string; onClick: () => void }
}

export function EmptyState({ variant, title, hint, action }: EmptyStateProps): React.JSX.Element {
  return (
    <div
      className={`ui-empty ui-empty-${variant}`}
      role={variant === 'error' ? 'alert' : 'status'}
      aria-busy={variant === 'loading' || undefined}
    >
      <div className="ui-empty-icon" aria-hidden="true">
        {variant === 'loading' ? <LoadingGlyph /> : variant === 'empty' ? <EmptyGlyph /> : <ErrorGlyph />}
      </div>
      <div className="ui-empty-title">{title}</div>
      {hint ? (
        <div className="ui-empty-hint">
          {variant === 'error' && typeof hint === 'string' ? localizedError(hint) : hint}
        </div>
      ) : null}
      {action ? (
        <button type="button" className="ui-empty-action" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  )
}

/** ✶ glyph sharing the breath keyframe declared in style.css. */
function LoadingGlyph(): React.JSX.Element {
  return <span className="ui-loading-glyph">✶</span>
}

/** Hollow circle — "nothing here yet" */
function EmptyGlyph(): React.JSX.Element {
  return (
    <svg
      width="56"
      height="56"
      viewBox="0 0 56 56"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <circle cx="28" cy="28" r="22" />
    </svg>
  )
}

/** Outlined triangle — "something went wrong" */
function ErrorGlyph(): React.JSX.Element {
  return (
    <svg
      width="56"
      height="56"
      viewBox="0 0 56 56"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M28 8L52 46H4z" />
      <path d="M28 22v10" />
      <circle cx="28" cy="38" r="1" fill="currentColor" />
    </svg>
  )
}
