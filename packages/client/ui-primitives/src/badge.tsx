import type { ReactNode } from 'react'

export type BadgeVariant = 'success' | 'warn' | 'error' | 'info' | 'neutral'

export interface BadgeProps {
  variant?: BadgeVariant
  className?: string
  children: ReactNode
}

export function Badge({ variant = 'neutral', className, children }: BadgeProps): React.JSX.Element {
  return (
    <span className={`ui-badge ui-badge-${variant}${className ? ` ${className}` : ''}`}>{children}</span>
  )
}
