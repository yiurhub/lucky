import type { ReactNode } from 'react';
import { EmptyState } from './empty-state';

export interface AsyncContentProps<T> {
  data: T | null;
  error?: string | null;
  isEmpty?: (d: T) => boolean;
  emptyTitle: string;
  emptyHint?: string;
  emptyAction?: { label: string; onClick: () => void };
  errorTitle?: string;
  loadingTitle?: string;
  /** Overrides the default loading placeholder. Pass a skeleton
   *  composition to show shaped placeholders instead of a spinner. */
  loading?: ReactNode;
  onRetry?: () => void;
  children: (data: T) => React.ReactNode;
}

export function AsyncContent<T>({
  data,
  error,
  isEmpty,
  emptyTitle,
  emptyHint,
  emptyAction,
  errorTitle = '加载失败',
  loadingTitle = '加载中…',
  loading,
  onRetry,
  children,
}: AsyncContentProps<T>): React.JSX.Element {
  if (error) {
    return (
      <EmptyState
        variant="error"
        title={errorTitle}
        hint={error}
        action={onRetry ? { label: '重试', onClick: onRetry } : undefined}
      />
    );
  }
  if (data === null) {
    return <>{loading ?? <EmptyState variant="loading" title={loadingTitle} />}</>;
  }
  if (isEmpty?.(data)) {
    return <EmptyState variant="empty" title={emptyTitle} hint={emptyHint} action={emptyAction} />;
  }
  return <>{children(data)}</>;
}
