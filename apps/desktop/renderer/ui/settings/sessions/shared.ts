// Shared types and helpers for the Sessions panel sub-components.

import type { SessionStats } from '@shared/types';
import type { ContextPressureProjection } from '@deepseek-ai/dsh-token-meter/client';

/** Shape of a single session row as returned by the live2d
 *  `sessions.list` IPC. Subset of the lucky backend's full
 *  SessionConfig — only the fields rendered in the list. */
export interface Session {
  id: string;
  persona: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  boundPersona?: string;
  active?: boolean;
  /** dsh's blank bit for the session: it never started a turn, so it holds no
   *  conversation. dsh's list shows such a row only while it is current. */
  blank?: boolean;
  /** Current-snapshot stats inlined by the list endpoint. Powers the
   *  card's role bars + usage ring without a second round-trip. */
  stats?: SessionStats | null;
  /** dsh's token-meter `contextPressure` projection for this session. The
   *  usage ring runs dsh's own `contextOccupancy` over it; null until a
   *  provider reports usage together with a route capacity. */
  contextPressure?: ContextPressureProjection | null;
}

/** Locale-aware short timestamp: 刚刚 / N 分钟前 / N 小时前 / 日期. */
export function fmtTimeShort(ts: number): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(ts).toLocaleDateString();
}
