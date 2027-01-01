import type { HTMLAttributes } from 'react'

/** Filled pills carry the semantic tint (`success`…`neutral`, plus the brand
 *  `accent`); `outline*` variants are the hairline box for annotations beside a
 *  row title; `code` is the monospace value chip; `overlay` is a dark caption
 *  over media; `solid-error` is the loud live indicator. */
export type BadgeVariant =
  | 'success'
  | 'warn'
  | 'error'
  | 'info'
  | 'neutral'
  | 'accent'
  | 'outline'
  | 'outline-success'
  | 'outline-warn'
  | 'outline-error'
  | 'outline-business'
  | 'solid-error'
  | 'code'
  | 'overlay'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant
  /** Leading status dot in the variant's text colour. */
  dot?: boolean
  /** Monospace typeface for identifiers, templates and kinds. */
  mono?: boolean
  /** Pill ends for the outline variants (the default is a hairline box). */
  pill?: boolean
}

/** Inline label for state, provenance and capability facts. Span attributes
 *  (title, role, aria-*) land on the rendered span. */
export function Badge({
  variant = 'neutral',
  dot = false,
  mono = false,
  pill = false,
  className,
  children,
  ...rest
}: BadgeProps): React.JSX.Element {
  const classes = [
    'ui-badge',
    `ui-badge-${variant}`,
    mono ? 'ui-badge--mono' : '',
    pill ? 'ui-badge--pill' : '',
    className ?? '',
  ].filter(Boolean).join(' ')
  return (
    <span {...rest} className={classes}>
      {dot ? <span className="ui-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
