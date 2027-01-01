import type { HTMLAttributes } from 'react'

/** Tint variants are filled pills; `outline*` variants are the hairline box
 *  for annotations beside a row title. */
export type BadgeVariant =
  | 'success'
  | 'warn'
  | 'error'
  | 'info'
  | 'neutral'
  | 'outline'
  | 'outline-success'
  | 'outline-error'
  | 'outline-business'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant
}

/** Inline label for state, provenance and capability facts. Span attributes
 *  (title, role, aria-*) land on the rendered span. */
export function Badge({ variant = 'neutral', className, children, ...rest }: BadgeProps): React.JSX.Element {
  return (
    <span {...rest} className={`ui-badge ui-badge-${variant}${className ? ` ${className}` : ''}`}>{children}</span>
  )
}
