// Delegated dsh Button — the only module in renderer/components that
// statically imports @deepseek-ai/dsh-client-ui-primitives. Isolated so
// the shared primitives barrel (pulled in by the lightweight ask /
// approval entries) stays dsh-free.

import { Button as DshButtonBase } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { installIconSprite } from './icon-sprite.js'

// The sprite is dsh artwork, so it rides with the first dsh component this
// document loads — not with the window boot the theme plugin used to charge.
void installIconSprite()

type DshButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'variant'> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'toolbar'
  size?: 'md' | 'sm'
  icon?: ReactNode
  className?: string | undefined
  children?: ReactNode
}

/** Re-export under a stable name for the lazy() boundary. */
export const DshButton = forwardRef<HTMLButtonElement, DshButtonProps>(function DshButton(props, ref) {
  return <DshButtonBase ref={ref} {...props} />
})
