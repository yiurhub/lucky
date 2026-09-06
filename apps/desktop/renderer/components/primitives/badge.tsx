import type { ReactNode } from 'react';

type BadgeVariant = 'success' | 'warn' | 'error' | 'info' | 'neutral';

interface BadgeProps {
  variant?: BadgeVariant;
  children: ReactNode;
}

export function Badge({ variant = 'neutral', children }: BadgeProps): React.JSX.Element {
  return <span className={`ui-badge ui-badge-${variant}`}>{children}</span>;
}
