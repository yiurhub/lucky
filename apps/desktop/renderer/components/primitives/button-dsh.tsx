// Delegated dsh Button — the only module in renderer/components that
// statically imports @deepseek-ai/dsh-client-ui-primitives. Isolated so
// the shared primitives barrel (pulled in by the lightweight ask /
// approval entries) stays dsh-free; settings surfaces load this chunk
// via preloadDshControls().

import { Button as DshButtonBase } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type DshButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'variant'> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'toolbar';
  size?: 'md' | 'sm';
  icon?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
};

/** Re-export under a stable name for the lazy() boundary. */
export function DshButton(props: DshButtonProps): React.JSX.Element {
  return <DshButtonBase {...props} />;
}
