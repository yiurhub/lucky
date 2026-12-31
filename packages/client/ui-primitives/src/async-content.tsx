import type { ReactNode } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { EmptyState } from './empty-state'
import { NS } from './locales.js'

export interface AsyncContentProps<T> {
  data: T | null
  error?: string | null
  isEmpty?: (d: T) => boolean
  emptyTitle: string
  emptyHint?: string
  emptyAction?: { label: string; onClick: () => void }
  errorTitle?: string
  /** Overrides the default loading placeholder. Pass a skeleton
   *  composition to show shaped placeholders instead of a spinner. */
  loading?: ReactNode
  onRetry?: () => void
  children: (data: T) => React.ReactNode
}

export function AsyncContent<T>({
  data,
  error,
  isEmpty,
  emptyTitle,
  emptyHint,
  emptyAction,
  errorTitle,
  loading,
  onRetry,
  children,
}: AsyncContentProps<T>): React.JSX.Element {
  const t = useT(NS)
  if (error) {
    return (
      <EmptyState
        variant="error"
        title={errorTitle ?? t('async.errorTitle')}
        hint={error}
        action={onRetry ? { label: t('async.retry'), onClick: onRetry } : undefined}
      />
    )
  }
  if (data === null) {
    return <>{loading ?? <EmptyState variant="loading" title={t('async.loading')} />}</>
  }
  if (isEmpty?.(data)) {
    return <EmptyState variant="empty" title={emptyTitle} hint={emptyHint} action={emptyAction} />
  }
  return <>{children(data)}</>
}
